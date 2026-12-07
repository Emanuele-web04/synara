// FILE: BotService.ts (layer)
// Purpose: SynBot on top of Hubs. A bot is a Hub (project kind "group") plus a bot profile; this
//          layer creates and edits them through ProjectAgentService, routes delegations between
//          bot chats with server-resolved provenance, settles them from the target's turns and
//          Hub work, reports back once, posts cards, computes the merge proof and runs Stop all.
// Layer: Server domain service
// See: docs/plans/synbot.md, ../Services/BotService.ts

import * as nodePath from "node:path";

import {
  BOT_BRIEF_MAX_LENGTH,
  BOT_CARD_ACTIVITY_KIND,
  BOT_CARD_BODY_MAX_LENGTH,
  BOT_CARD_RESOLVED_ACTIVITY_KIND,
  BOT_CARD_TITLE_MAX_LENGTH,
  BOT_CONTROL_ACTIVITY_KIND,
  BOT_DELEGATION_ACTIVITY_KIND,
  BOT_DELEGATION_MAX_DEPTH,
  BOT_DELEGATION_MESSAGE_PREFIX,
  BOT_DELEGATION_TERMINAL_STATES,
  BOT_DELEGATIONS_PER_TURN,
  BOT_MESSAGE_REACTIONS_MAX,
  BOT_REPORT_ACTIVITY_KIND,
  BOT_REPORT_MESSAGE_PREFIX,
  BOT_RULE_ALLOWED_ACTIVITY_KIND,
  BOT_RULES_MAX,
  ApprovalRequestId,
  BotCard,
  CommandId,
  DEFAULT_MODEL_BY_PROVIDER,
  DEFAULT_PROJECT_AGENT_LIMITS,
  EventId,
  MODEL_OPTIONS_BY_PROVIDER,
  MessageId,
  ModelSelection,
  ProjectId,
  SYNBOT_MAIN_BOT_NAME,
  ThreadId,
  TurnId,
  hubWorkItem,
  type Bot,
  type BotCardResolution,
  type BotDelegation,
  type BotDelegationNotice,
  type BotDraft,
  type BotMascot,
  type BotMergeProof,
  type BotMessageReactions,
  type BotReportNotice,
  type BotRuleAllowedNotice,
  type BotScope,
  type BotSettings,
  type BotStreamEvent,
  type BotsSnapshot,
  type HubWorkRecord,
  type HubWorkSourceMessage,
  type OrchestrationCommand,
  type OrchestrationMessage,
  type OrchestrationThreadShell,
  type ProjectAgentConfig,
  type ProviderKind,
} from "@synara/contracts";
import { BOT_TEMPLATES, economyModelSlug, suggestBotDrafts } from "@synara/shared/bots";
import { slugifyGroupTitle } from "@synara/shared/groupSlug";
import { isOrdinaryProjectRow } from "@synara/shared/projectContainers";
import { MEMORY_AUTO_DOCUMENT_PATH } from "@synara/shared/projectAgent";
import {
  Cause,
  Deferred,
  Effect,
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

import { accountStateDirectory } from "../../accountAuth.ts";
import { stableGatewayDigest } from "../../agentGateway/creationUtils.ts";
import { isHumanMessage } from "../../agentGateway/hubWorkSource.ts";
import { ServerConfig } from "../../config.ts";
import { GitCore } from "../../git/Services/GitCore.ts";
import { prepareGroupWorkspaceRoot } from "../../groupWorkspaceScaffold.ts";
import { OrchestrationEngineService } from "../../orchestration/Services/OrchestrationEngine.ts";
import { ProjectionSnapshotQuery } from "../../orchestration/Services/ProjectionSnapshotQuery.ts";
import {
  BotRepository,
  type BotDelegationRecord,
  type BotProfileRecord,
  type BotReactionRecord,
} from "../../persistence/Services/BotRepository.ts";
import { HubWorkRepository } from "../../persistence/Services/HubWorkRepository.ts";
import { ProjectAgentRepository } from "../../persistence/Services/ProjectAgentRepository.ts";
import { ProjectionTurnRepository } from "../../persistence/Services/ProjectionTurns.ts";
import { makeHubWorkService } from "../../projectAgent/hubWorkService.ts";
import { ProjectAgentService } from "../../projectAgent/Services/ProjectAgentService.ts";
import { ProviderHealth } from "../../provider/Services/ProviderHealth.ts";
import { PullRequestService } from "../../pullRequests/Services/PullRequestService.ts";
import { ServerSettingsService } from "../../serverSettings.ts";
import {
  clip,
  describeBotScope,
  renderBotContextSection,
  renderDelegationMessage,
  renderDelegationReport,
  summarizeDelegationResult,
  type DelegationReportEntry,
} from "../botPrompts.ts";
import { ruleCommandOf } from "../botApprovalRules.ts";
import { rankBotProviders } from "../botEngines.ts";
import { isReactionEmoji, toggleReaction } from "../botReactions.ts";
import { ACTIVE_ITEM_STATES, evaluateDelegationSettlement } from "../delegationSettle.ts";
import { evaluateMergeProof } from "../mergeProof.ts";
import {
  BotService,
  BotServiceError,
  type BotCaller,
  type BotServiceShape,
} from "../Services/BotService.ts";
import {
  SYNBOT_SUBSCRIPTION_REQUIRED_MESSAGE,
  SYNBOT_UNAVAILABLE_MESSAGE,
  checkServerSynbotAltoAccess,
  isServerSynbotEnabled,
  onServerAltoAccessRevoked,
  requiresServerSynbotAlto,
} from "../synbotGate.ts";

const USER = { kind: "user" } as const;
const MAIN_ROLE = "Routes work to the right bot";
const MAIN_MASCOT: BotMascot = { shape: "synara", color: "#1a80fa" };
const RECENT_DELEGATIONS = 60;
const TASKS_PER_BOT = 40;
const RECENT_TASK_MS = 7 * 24 * 60 * 60 * 1000;
const PENDING_TURN_START_POLL_MS = 100;
const PENDING_TURN_START_MAX_POLLS = 100;
/** How often a host that requires Alto, with SynBot streams open, confirms the access they opened with. */
const STREAM_ALTO_RECHECK_MS = 5 * 60_000;
/**
 * How many approval requests the rule matcher remembers at once (bot command requests waiting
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
/** Saved but never delivered: sent without a start, or still waiting for the user's Start. */
/** The delegations a thread's event concerns: those to or from it; all of them for a sweep. */
const relevantTo = (records: readonly BotDelegationRecord[], threadId: ThreadId | undefined) =>
  threadId
    ? records.filter((record) => record.toThreadId === threadId || record.fromThreadId === threadId)
    : records;
const isUndelivered = (record: BotDelegationRecord) =>
  record.settledAt === null &&
  ((record.state === "sent" && record.startedAt === null) || record.state === "awaiting-start");
const decodeModelSelection = Schema.decodeUnknownSync(ModelSelection);
const decodeCard = Schema.decodeUnknownOption(BotCard);

const isoNow = () => new Date().toISOString();
const fail = (message: string, code: BotServiceError["code"], cause?: unknown) =>
  new BotServiceError({ message, code, ...(cause !== undefined ? { cause } : {}) });
const toServiceError =
  (message: string, code: BotServiceError["code"] = "storage") =>
  (cause: unknown) =>
    cause instanceof BotServiceError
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

const toDelegation = (record: BotDelegationRecord): BotDelegation => ({
  id: record.id,
  requestId: record.requestId,
  rootId: record.rootId,
  depth: record.depth,
  fromBotId: record.fromBotId,
  fromThreadId: record.fromThreadId,
  toBotId: record.toBotId,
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
const mergeSourceMessages = (records: readonly BotDelegationRecord[]) => {
  const sources = new Map<string, HubWorkSourceMessage>();
  for (const record of records)
    for (const source of record.sourceMessages) sources.set(source.messageId, source);
  return [...sources.values()];
};

/** "synara" is SynBot's own shape; any other bot asking for it gets a circle. */
const nonMainMascot = (mascot: BotMascot): BotMascot =>
  mascot.shape === "synara" ? { ...mascot, shape: "circle" } : mascot;

/** What `refreshBotStatus` compares to decide whether a bot changed since it was published. */
const statusSignature = (bot: Bot) => `${bot.status}:${bot.revision}:${bot.updatedAt}`;

/** Reaction rows (sorted by thread, message, then time) as one entry per message. */
const groupReactions = (records: readonly BotReactionRecord[]): BotMessageReactions[] => {
  const grouped = new Map<string, { threadId: ThreadId; messageId: string; emoji: string[] }>();
  for (const record of records) {
    const key = `${record.threadId}\u0000${record.messageId}`;
    const entry = grouped.get(key) ?? {
      threadId: record.threadId,
      messageId: record.messageId,
      emoji: [],
    };
    // Two adds racing past the cap can store one too many; the wire never carries more.
    if (entry.emoji.length < BOT_MESSAGE_REACTIONS_MAX) entry.emoji.push(record.emoji);
    grouped.set(key, entry);
  }
  return [...grouped.values()];
};

const make = Effect.gen(function* () {
  const repository = yield* BotRepository;
  const projectAgent = yield* ProjectAgentService;
  const projectAgentRepository = yield* ProjectAgentRepository;
  const hubWorkRepository = yield* HubWorkRepository;
  const snapshotQuery = yield* ProjectionSnapshotQuery;
  const projectionTurns = yield* ProjectionTurnRepository;
  const orchestrationEngine = yield* OrchestrationEngineService;
  const serverConfig = yield* ServerConfig;
  const providerHealth = yield* ProviderHealth;
  const serverSettings = yield* ServerSettingsService;
  const git = yield* GitCore;
  const fileSystem = yield* FileSystem.FileSystem;
  const pathService = yield* Path.Path;
  const pullRequests = yield* Effect.serviceOption(PullRequestService);
  const events = yield* PubSub.unbounded<BotStreamEvent>();
  const createLock = yield* Semaphore.make(1);
  const settleLock = yield* Semaphore.make(1);
  const hubWork = makeHubWorkService({
    repository: hubWorkRepository,
    projectAgentRepository,
    projectAgentService: projectAgent,
    snapshotQuery,
  });
  const lastPublishedStatus = new Map<ProjectId, string>();
  /** Ends each open SynBot stream on a host that requires Alto; one entry per stream. */
  const openStreamRevokers = new Set<() => void>();
  const credentialDir = accountStateDirectory(serverConfig.baseDir, serverConfig.devUrl);
  const hasSynbotAccess = Effect.suspend(() => {
    if (!isServerSynbotEnabled()) return Effect.succeed(false);
    if (!requiresServerSynbotAlto()) return Effect.succeed(true);
    return Effect.promise(() => checkServerSynbotAltoAccess(credentialDir));
  });
  /**
   * SynBot exists on this host. Enough for stopping, cancelling and dismissing: ending work never
   * needs an entitlement, so a user who signed out or lost Alto can still stop running bots.
   */
  const requireAvailable = Effect.suspend(() =>
    isServerSynbotEnabled()
      ? Effect.void
      : Effect.fail(fail(SYNBOT_UNAVAILABLE_MESSAGE, "unavailable")),
  );
  /** SynBot exists and this host's entitlement allows starting or accepting work. */
  const requireEnabled = Effect.gen(function* () {
    yield* requireAvailable;
    if (requiresServerSynbotAlto()) {
      const granted = yield* Effect.promise(() => checkServerSynbotAltoAccess(credentialDir));
      if (!granted) {
        return yield* Effect.fail(
          fail(SYNBOT_SUBSCRIPTION_REQUIRED_MESSAGE, "subscription-required"),
        );
      }
    }
  });

  const publish = (event: BotStreamEvent) => PubSub.publish(events, event).pipe(Effect.asVoid);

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
      .pipe(Effect.mapError(toServiceError("Could not load the bot.")));

  const activeDelegationsOrEmpty = () =>
    repository
      .listActiveDelegations()
      .pipe(Effect.orElseSucceed(() => [] as BotDelegationRecord[]));

  const requireActiveDelegations = () =>
    repository
      .listActiveDelegations()
      .pipe(Effect.mapError(toServiceError("Could not load delegations.")));

  /** What the target of `record` handed on since it was created. */
  const onwardDelegationsOf = (record: BotDelegationRecord) =>
    repository
      .listDelegationsFromThread({ fromThreadId: record.toThreadId, since: record.createdAt })
      .pipe(Effect.orElseSucceed(() => [] as readonly BotDelegationRecord[]));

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

  const statusFor = (input: {
    readonly config: ProjectAgentConfig;
    readonly shell: OrchestrationThreadShell | null;
    readonly items: readonly HubWorkRecord[];
    readonly awaitingStart: boolean;
  }): Bot["status"] => {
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

  const assembleBot = (profile: BotProfileRecord) =>
    Effect.gen(function* () {
      const config = yield* configOption(profile.projectId);
      if (Option.isNone(config)) return null;
      const shell = yield* threadShellOption(config.value.coordinatorThreadId);
      const items = yield* listItems(profile.projectId);
      const delegations = yield* activeDelegationsOrEmpty();
      const instructions = yield* readInstructions(profile.projectId);
      const readMark = yield* repository
        .getReadMark(profile.projectId)
        .pipe(Effect.orElseSucceed(() => null));
      const rules = yield* repository
        .listRules(profile.projectId)
        .pipe(Effect.orElseSucceed(() => []));
      const taskModel = config.value.workerRouting?.modelSelection;
      const bot: Bot = {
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
              delegation.toBotId === profile.projectId && delegation.state === "awaiting-start",
          ),
        }),
        revision: config.value.revision + profile.revision,
        createdAt: profile.createdAt,
        updatedAt:
          profile.updatedAt > config.value.updatedAt ? profile.updatedAt : config.value.updatedAt,
        ...(readMark ? { readAt: readMark.readAt, markedUnread: readMark.markedUnread } : {}),
        rules: rules.map((rule) => ({
          kind: rule.kind,
          command: rule.command,
          createdAt: rule.createdAt,
        })),
      };
      return bot;
    });

  const loadBot = (projectId: ProjectId) =>
    Effect.gen(function* () {
      const profile = yield* loadProfile(projectId);
      if (!profile) return null;
      return yield* assembleBot(profile);
    });

  const requireBot = (projectId: ProjectId) =>
    loadBot(projectId).pipe(
      Effect.flatMap((bot) =>
        bot ? Effect.succeed(bot) : Effect.fail(fail("Bot was not found.", "not-found")),
      ),
    );

  const listBots = () =>
    Effect.gen(function* () {
      const profiles = yield* repository
        .listProfiles()
        .pipe(Effect.mapError(toServiceError("Could not list bots.")));
      const bots = yield* Effect.forEach(profiles, assembleBot, { concurrency: 4 });
      return bots.filter((bot): bot is Bot => bot !== null);
    });

  const publishBot = (projectId: ProjectId) =>
    loadBot(projectId).pipe(
      Effect.flatMap((bot) => {
        if (!bot) return Effect.void;
        lastPublishedStatus.set(bot.id, statusSignature(bot));
        return publish({ type: "bot-upserted", bot });
      }),
      Effect.catch(() => Effect.void),
    );

  /** Republish only when the derived status changed (cheap enough to call on every event). */
  const refreshBotStatus = (projectId: ProjectId) =>
    loadBot(projectId).pipe(
      Effect.flatMap((bot) => {
        if (!bot) return Effect.void;
        const signature = statusSignature(bot);
        if (lastPublishedStatus.get(bot.id) === signature) return Effect.void;
        lastPublishedStatus.set(bot.id, signature);
        return publish({ type: "bot-upserted", bot });
      }),
      Effect.catch(() => Effect.void),
    );

  const publishDelegation = (record: BotDelegationRecord) =>
    publish({ type: "delegation-upserted", delegation: toDelegation(record) }).pipe(
      Effect.andThen(refreshBotStatus(record.toBotId)),
      Effect.andThen(refreshBotStatus(record.fromBotId)),
    );

  const getSettings = () =>
    repository
      .getSettings()
      .pipe(Effect.mapError(toServiceError("Could not load SynBot settings.")));

  // ── Thread writes ──────────────────────────────────────────────────

  const appendActivity = (input: {
    readonly threadId: ThreadId;
    readonly id: string;
    readonly kind: string;
    readonly summary: string;
    readonly payload: unknown;
    readonly tone?: "info" | "approval" | "error";
    /** The turn it belongs to; none for SynBot's own cards. */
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
        Effect.mapError(toServiceError("Could not write to the bot thread.")),
      );
  };

  // A thread keeps one pending turn start until the provider turn it asked for is running. A
  // second start in that window replaces it, so the first turn is attributed to the second
  // message and the first message never gets a turn. Two hand-offs to one bot in a single turn
  // hit that window, so a bot's turn start waits until the slot clears (bounded: a start that
  // never runs must not block the bot forever).
  const awaitPendingTurnStartCleared = (threadId: ThreadId) =>
    Effect.gen(function* () {
      for (let attempt = 0; attempt < PENDING_TURN_START_MAX_POLLS; attempt += 1) {
        const pending = yield* projectionTurns
          .getPendingTurnStartByThreadId({ threadId })
          .pipe(Effect.orElseSucceed(() => Option.none()));
        if (Option.isNone(pending)) return;
        yield* Effect.sleep(PENDING_TURN_START_POLL_MS);
      }
      yield* Effect.logWarning("synbot.turn_start.pending_slot_timeout", { threadId });
    });

  const startTurn = (input: {
    readonly threadId: ThreadId;
    readonly commandId: string;
    readonly messageId: string;
    readonly text: string;
  }) =>
    Effect.gen(function* () {
      yield* awaitPendingTurnStartCleared(input.threadId);
      const shell = yield* snapshotQuery
        .getThreadShellById(input.threadId)
        .pipe(Effect.mapError(toServiceError("Could not load the bot thread.")));
      if (Option.isNone(shell))
        return yield* Effect.fail(fail("The bot thread no longer exists.", "not-found"));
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
        Effect.mapError(toServiceError("Could not start the bot's turn.")),
      );
    });

  const interruptThread = (threadId: ThreadId, reason: string) =>
    orchestrationEngine
      .dispatch({
        type: "thread.turn.interrupt",
        commandId: CommandId.makeUnsafe(`synbot:${reason}:${threadId}:${Date.now()}`),
        threadId,
        requestedBy: "user",
        createdAt: isoNow(),
      } as OrchestrationCommand)
      .pipe(Effect.asVoid, Effect.mapError(toServiceError("Could not stop the thread.")));

  /** Posts a card; its title and body are clipped to the card schema, which the answer decodes. */
  const postCard = (input: {
    readonly threadId: ThreadId;
    readonly card: BotCard;
    readonly summary: string;
  }) =>
    appendActivity({
      threadId: input.threadId,
      id: input.card.id,
      kind: BOT_CARD_ACTIVITY_KIND,
      summary: input.summary,
      payload: {
        ...input.card,
        title: clip(input.card.title, BOT_CARD_TITLE_MAX_LENGTH),
        ...(input.card.body === undefined
          ? {}
          : { body: clip(input.card.body, BOT_CARD_BODY_MAX_LENGTH) }),
      } satisfies BotCard,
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

  const uniqueBotFolder = (name: string) =>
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
      const base = `bot-${slugifyGroupTitle(name)}`;
      for (let suffix = 1; ; suffix += 1) {
        const slug = suffix === 1 ? base : `${base}-${suffix}`;
        if (!taken.has(slug.toLowerCase())) return nodePath.join(root, slug);
      }
    });

  /** Keeps the Hub's linked projects equal to the bot's scope ("all": every ordinary project). */
  const syncScopeLinks = (projectId: ProjectId, scope: BotScope) =>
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
              requestId: `synbot-link:${projectId}:${linkedProjectId}`,
              projectId,
              linkedProjectId,
            },
            USER,
          )
          .pipe(
            Effect.catch((error) =>
              Effect.logDebug("SynBot could not link a project to a bot", {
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
              requestId: `synbot-unlink:${projectId}:${linkedProjectId}:${Date.now()}`,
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
      // Right after launch the health probe may not have reported yet. Only bot creation picks
      // an engine, so probe once in the foreground rather than guess an engine that cannot run.
      if (
        (Object.keys(DEFAULT_MODEL_BY_PROVIDER) as ProviderKind[]).some(
          (provider) =>
            isEnabled(provider) && !statuses.some((entry) => entry.provider === provider),
        )
      ) {
        statuses = yield* providerHealth.refresh;
      }
      return rankBotProviders({ isEnabled, statuses });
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

  const createBot = (spec: {
    readonly requestId: string;
    readonly kind: "main" | "bot";
    readonly name: string;
    readonly role: string;
    readonly mascot: BotMascot;
    readonly instructions: string;
    readonly scope: BotScope;
    readonly modelSelection: ModelSelection;
    readonly taskModelSelection?: ModelSelection | undefined;
    readonly autonomy: "auto" | "ask";
    readonly pinnedSkills: BotProfileRecord["pinnedSkills"];
    readonly pinned: boolean;
  }) =>
    createLock.withPermits(1)(
      Effect.gen(function* () {
        // The request id fixes the project id, so a retried create finds the first attempt.
        const projectId = ProjectId.makeUnsafe(
          `bot-${stableGatewayDigest({ requestId: spec.requestId }, 24)}`,
        );
        const existingProfile = yield* loadProfile(projectId);
        if (existingProfile) return yield* requireBot(projectId);
        if (spec.kind === "main") {
          const main = yield* repository
            .getMainProfile()
            .pipe(Effect.mapError(toServiceError("Could not load SynBot.")));
          if (main) return yield* requireBot(main.projectId);
        }
        const project = yield* snapshotQuery
          .getProjectShellById(projectId)
          .pipe(Effect.mapError(toServiceError("Could not load the bot's project.")));
        if (Option.isNone(project)) {
          const workspaceRoot = yield* uniqueBotFolder(spec.name);
          yield* prepareGroupWorkspaceRoot(workspaceRoot).pipe(
            Effect.provideService(FileSystem.FileSystem, fileSystem),
            Effect.provideService(Path.Path, pathService),
            Effect.mapError(toServiceError("Could not create the bot's folder.")),
          );
          yield* orchestrationEngine
            .dispatch({
              type: "project.create",
              commandId: CommandId.makeUnsafe(`synbot-create:${projectId}`),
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
              Effect.mapError(toServiceError("Could not create the bot.")),
            );
        }
        yield* projectAgent
          .configure(
            {
              requestId: `synbot-configure:${projectId}`,
              projectId,
              coordinatorName: spec.name,
              coordinatorModelSelection: spec.modelSelection,
              // Tasks edit in their own worktree; the chat itself stays approval-required.
              workerRouting: {
                ...(spec.taskModelSelection ? { modelSelection: spec.taskModelSelection } : {}),
                runtimeMode: "full-access",
              },
              limits: { ...DEFAULT_PROJECT_AGENT_LIMITS, maxConcurrentWorkers: 1 },
              captureEnabled: true,
              ...(spec.instructions.trim()
                ? { importedInstructions: `# Instructions\n\n${spec.instructions.trim()}\n` }
                : {}),
              coordinatorColor: spec.mascot.color,
              autoMemoryEnabled: true,
              greeting:
                spec.kind === "main"
                  ? `I'm ${spec.name}. Ask me for anything: I answer quick questions myself, hand work to the bot that fits, and give you one short recap when it's done. Tasks run in their own worktree.`
                  : `I'm ${spec.name}${spec.role ? `, ${spec.role}` : ""}. Ask me for anything in my area: I answer directly or start tasks in their own worktree, and report back when they finish.`,
            },
            USER,
          )
          .pipe(Effect.mapError(toServiceError("Could not set up the bot.", "invalid")));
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
          .pipe(Effect.mapError(toServiceError("Could not save the bot.")));
        yield* syncScopeLinks(projectId, spec.scope);
        yield* publishBot(projectId);
        return yield* requireBot(projectId);
      }),
    );

  const ensureMain: BotServiceShape["ensureMain"] = (input) =>
    Effect.gen(function* () {
      yield* requireEnabled;
      const main = yield* repository
        .getMainProfile()
        .pipe(Effect.mapError(toServiceError("Could not load SynBot.")));
      if (main) {
        const bot = yield* loadBot(main.projectId);
        if (bot) return bot;
      }
      return yield* createBot({
        requestId: "synbot-main",
        kind: "main",
        name: SYNBOT_MAIN_BOT_NAME,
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

  const create: BotServiceShape["create"] = (input) =>
    Effect.gen(function* () {
      yield* requireEnabled;
      return yield* createBot({
        requestId: input.requestId,
        kind: "bot",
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

  const update: BotServiceShape["update"] = (input) =>
    Effect.gen(function* () {
      yield* requireEnabled;
      const profile = yield* loadProfile(input.id);
      if (!profile) return yield* Effect.fail(fail("Bot was not found.", "not-found"));
      const config = yield* projectAgentRepository
        .getConfig(input.id)
        .pipe(Effect.mapError(toServiceError("Could not load the bot.")));
      if (Option.isNone(config)) return yield* Effect.fail(fail("Bot was not found.", "not-found"));
      if (
        input.expectedRevision !== undefined &&
        input.expectedRevision !== config.value.revision + profile.revision
      ) {
        return yield* Effect.fail(fail("The bot changed. Reload and retry.", "conflict"));
      }
      if (
        profile.kind === "main" &&
        input.name !== undefined &&
        input.name !== config.value.coordinatorName
      ) {
        return yield* Effect.fail(fail("SynBot cannot be renamed.", "forbidden"));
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
              requestId: `synbot-update:${input.id}:${config.value.revision}`,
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
          )
          .pipe(Effect.mapError(toServiceError("Could not update the bot.", "invalid")));
      }
      if (input.instructions !== undefined) {
        const head = yield* projectAgentRepository
          .getDocumentHead(input.id, "instructions.md")
          .pipe(Effect.orElseSucceed(() => Option.none()));
        yield* projectAgent
          .writeDocument(
            {
              requestId: `synbot-instructions:${input.id}:${Date.now()}`,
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
        .pipe(Effect.mapError(toServiceError("Could not save the bot.")));
      if (input.scope !== undefined && profile.kind !== "main")
        yield* syncScopeLinks(input.id, scope);
      yield* publishBot(input.id);
      return yield* requireBot(input.id);
    });

  const remove: BotServiceShape["remove"] = (input) =>
    Effect.gen(function* () {
      yield* requireEnabled;
      const profile = yield* loadProfile(input.id);
      if (!profile) return;
      if (profile.kind === "main")
        return yield* Effect.fail(fail("SynBot cannot be removed.", "forbidden"));
      // Its hand-offs end with it: what it handed on stops, and work handed to it fails back to
      // the asker, who is told. Otherwise they stay open and hold their whole request's recap.
      const removing = yield* loadBot(input.id);
      const name = removing?.name ?? "The bot";
      yield* settleLock.withPermits(1)(
        Effect.gen(function* () {
          const open = (yield* requireActiveDelegations()).filter(
            (record) =>
              record.settledAt === null &&
              (record.fromBotId === input.id || record.toBotId === input.id),
          );
          for (const record of open) {
            yield* endDelegation(
              record,
              record.toBotId === input.id
                ? { state: "failed", resultSummary: `${name} was removed.` }
                : { state: "cancelled" },
            );
          }
        }),
      );
      const project = yield* snapshotQuery
        .getProjectShellById(input.id)
        .pipe(Effect.mapError(toServiceError("Could not load the bot.")));
      if (Option.isSome(project)) {
        yield* projectAgent
          .deleteGroup(
            {
              requestId: `synbot-remove:${input.id}`,
              projectId: input.id,
              confirmName: project.value.title,
            },
            USER,
          )
          .pipe(Effect.mapError(toServiceError("Could not remove the bot.")));
      }
      const removedThreadId = removing?.threadId;
      yield* repository
        .deleteProfile(input.id)
        .pipe(Effect.mapError(toServiceError("Could not remove the bot.")));
      // Its chat's reactions and read mark go with it; failing to drop them only leaves rows
      // no bot refers to, which the snapshot already skips.
      if (removedThreadId) {
        yield* repository
          .deleteReactionsForThread(removedThreadId)
          .pipe(Effect.catch(() => Effect.void));
      }
      yield* repository.deleteReadMark(input.id).pipe(Effect.catch(() => Effect.void));
      // Its rules go with it, so they can never approve anything again.
      yield* repository.deleteRulesForBot(input.id).pipe(Effect.catch(() => Effect.void));
      forgetRuleRequestsOf(input.id);
      lastPublishedStatus.delete(input.id);
      yield* publish({ type: "bot-removed", botId: input.id });
      // Report the hand-offs that failed with it.
      yield* evaluateDelegations({});
    });

  const updateSettings: BotServiceShape["updateSettings"] = (input) =>
    Effect.gen(function* () {
      yield* requireEnabled;
      const current = yield* getSettings();
      const next: BotSettings = {
        recapMode: input.recapMode ?? current.recapMode,
        controlWithoutAsking: input.controlWithoutAsking ?? current.controlWithoutAsking,
        mergeProofEnabled: input.mergeProofEnabled ?? current.mergeProofEnabled,
        maxParallelTasks: input.maxParallelTasks ?? current.maxParallelTasks,
      };
      yield* repository
        .putSettings(next)
        .pipe(Effect.mapError(toServiceError("Could not save SynBot settings.")));
      yield* publish({ type: "settings-updated", settings: next });
      return next;
    });

  const snapshot: BotServiceShape["snapshot"] = () =>
    Effect.gen(function* () {
      yield* requireEnabled;
      const bots = yield* listBots();
      const settings = yield* getSettings();
      const delegations = yield* repository
        .listRecentDelegations(RECENT_DELEGATIONS)
        .pipe(Effect.mapError(toServiceError("Could not load delegations.")));
      const cutoff = Date.now() - RECENT_TASK_MS;
      const tasks: Array<BotsSnapshot["tasks"][number]> = [];
      for (const bot of bots) {
        const items = (yield* listItems(bot.id))
          .filter(
            (item) =>
              !["completed", "failed", "cancelled"].includes(item.state) ||
              Date.parse(item.updatedAt) >= cutoff,
          )
          .toSorted((left, right) => right.updatedAt.localeCompare(left.updatedAt))
          .slice(0, TASKS_PER_BOT);
        for (const item of items) tasks.push({ botId: bot.id, task: hubWorkItem(item) });
      }
      const botThreads = new Set<string>(bots.map((bot) => bot.threadId));
      const reactions = groupReactions(
        (yield* repository
          .listReactions()
          .pipe(Effect.mapError(toServiceError("Could not load reactions.")))).filter((record) =>
          botThreads.has(record.threadId),
        ),
      );
      return { bots, settings, delegations: delegations.map(toDelegation), tasks, reactions };
    });

  // ── Callers and delegation ─────────────────────────────────────────

  const threadMessages = (threadId: ThreadId) =>
    snapshotQuery.getThreadDetailWithoutActivitiesById(threadId).pipe(
      Effect.map((detail) => (Option.isSome(detail) ? detail.value.messages : [])),
      Effect.orElseSucceed(() => [] as readonly OrchestrationMessage[]),
    );

  /** The delegation context of a turn, from the message that started it. */
  const callerFromMessage = (bot: Bot, turnId: string | null, pendingMessageId: string | null) =>
    Effect.gen(function* () {
      const base: BotCaller = {
        bot,
        turnId,
        delegationId: null,
        chain: [bot.id],
        depth: 0,
        humanRooted: false,
        sourceMessages: [],
      };
      if (!pendingMessageId) return base;
      if (pendingMessageId.startsWith(BOT_DELEGATION_MESSAGE_PREFIX)) {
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
      if (pendingMessageId.startsWith(BOT_REPORT_MESSAGE_PREFIX)) {
        const reported = yield* repository
          .listDelegationsByReportMessage(pendingMessageId)
          .pipe(Effect.orElseSucceed(() => [] as BotDelegationRecord[]));
        const parent = reported[0];
        return {
          ...base,
          chain: parent ? parent.chain.slice(0, -1) : base.chain,
          depth: parent ? Math.max(0, parent.depth - 1) : 0,
          sourceMessages: mergeSourceMessages(reported),
        };
      }
      const messages = yield* threadMessages(bot.threadId);
      const message = messages.find((entry) => entry.id === pendingMessageId);
      if (message && isHumanMessage(message)) {
        return {
          ...base,
          humanRooted: true,
          sourceMessages: [
            {
              threadId: bot.threadId,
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
      // A Hub wake while this bot works on a delegation keeps that delegation's provenance.
      if (message?.dispatchOrigin === "automation") {
        const candidates = (yield* activeDelegationsOrEmpty()).filter(
          (record) => record.toBotId === bot.id && record.settledAt === null,
        );
        let open: BotDelegationRecord | undefined;
        if (candidates.length === 1) {
          open = candidates[0];
        } else if (candidates.length > 1) {
          const items = yield* listItems(bot.id).pipe(Effect.orElseSucceed(() => []));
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
   * The bot whose chat is `threadId`; null for every other thread. This runs for every turn of
   * every chat, so the cheap bot lookup comes first and only a bot's own chat reaches the Alto
   * check, which fails with `subscription-required` when the host requires Alto and lacks it.
   */
  const botForThread = (threadId: ThreadId) =>
    Effect.gen(function* () {
      if (!isServerSynbotEnabled()) return null;
      const config = yield* coordinatorConfigOption(threadId);
      if (Option.isNone(config)) return null;
      const profile = yield* repository
        .getProfile(config.value.projectId)
        .pipe(Effect.orElseSucceed(() => null));
      if (!profile) return null;
      yield* requireEnabled;
      return yield* assembleBot(profile).pipe(Effect.orElseSucceed(() => null));
    });

  const resolveCaller: BotServiceShape["resolveCaller"] = (input) =>
    Effect.gen(function* () {
      const bot = yield* botForThread(input.threadId);
      if (!bot) return null;
      if (input.turnId === null) return yield* callerFromMessage(bot, null, null);
      const turn = yield* projectionTurns
        .getByTurnId({ threadId: input.threadId, turnId: TurnId.makeUnsafe(input.turnId) })
        .pipe(Effect.orElseSucceed(() => Option.none()));
      return yield* callerFromMessage(
        bot,
        input.turnId,
        Option.isSome(turn) ? turn.value.pendingMessageId : null,
      );
    });

  const formatContextForTurn: BotServiceShape["formatContextForTurn"] = (input) =>
    Effect.gen(function* () {
      // A locked bot gets no SynBot context; its tools answer why.
      const bot = yield* botForThread(input.threadId).pipe(Effect.orElseSucceed(() => null));
      if (!bot) return "";
      const caller = yield* callerFromMessage(bot, null, input.messageId);
      const bots = yield* listBots();
      const settings = yield* getSettings();
      const scopeProjectNames =
        bot.scope.projects === "all"
          ? []
          : (yield* snapshotQuery
              .getProjectShellsByIds(bot.scope.projects)
              .pipe(Effect.orElseSucceed(() => []))).map((project) => project.title);
      const names = new Map(bots.map((entry) => [entry.id, entry.name]));
      const roster = yield* Effect.forEach(bots, (entry) =>
        Effect.gen(function* () {
          const scopeLabel =
            entry.scope.projects === "all"
              ? describeBotScope(entry.scope, [])
              : describeBotScope(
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
            // SynBot reads every bot's memory to route well; bots see each other's roles only.
            memoryIndex:
              bot.kind === "main" && entry.id !== bot.id ? yield* readMemoryIndex(entry.id) : "",
          };
        }),
      );
      return renderBotContextSection({
        bot: {
          id: bot.id,
          kind: bot.kind,
          name: bot.name,
          role: bot.role,
          scope: bot.scope,
          scopeProjectNames,
          pinnedSkills: bot.pinnedSkills,
        },
        roster,
        delegation: {
          chainNames: caller.chain.slice(0, -1).map((id) => names.get(id) ?? "a removed bot"),
          depth: caller.depth,
          humanRooted: caller.humanRooted,
        },
        controlWithoutAsking: settings.controlWithoutAsking,
      });
    }).pipe(Effect.orElseSucceed(() => ""));

  const roster: BotServiceShape["roster"] = () => requireEnabled.pipe(Effect.andThen(listBots()));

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
    record: BotDelegationRecord,
    requesterShell: OrchestrationThreadShell | null,
  ) => {
    if (record.settledAt !== null || record.state !== "sent" || record.startedAt !== null)
      return false;
    if (delivering.has(record.id)) return false;
    const activeTurnId = requesterShell?.session?.activeTurnId ?? null;
    return record.fromTurnId !== null ? activeTurnId !== record.fromTurnId : activeTurnId === null;
  };

  const dispatchDelegation = (record: BotDelegationRecord) =>
    Effect.suspend(() => {
      delivering.add(record.id);
      return dispatchDelegationNow(record).pipe(
        Effect.ensuring(Effect.sync(() => delivering.delete(record.id))),
      );
    });

  const dispatchDelegationNow = (record: BotDelegationRecord) =>
    Effect.gen(function* () {
      const from = yield* loadBot(record.fromBotId);
      yield* startTurn({
        threadId: record.toThreadId,
        commandId: `${record.messageId}:start`,
        messageId: record.messageId,
        text: renderDelegationMessage({
          delegationId: record.id,
          fromName: from?.name ?? "another bot",
          brief: record.brief,
          sourceMessages: record.sourceMessages,
        }),
      });
      const next: BotDelegationRecord = {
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

  const delegate: BotServiceShape["delegate"] = (input) =>
    Effect.gen(function* () {
      yield* requireEnabled;
      const { caller } = input;
      const target = yield* requireBot(input.targetBotId);
      if (target.id === caller.bot.id) {
        return yield* Effect.fail(
          fail("A bot cannot delegate to itself; start a task instead.", "invalid"),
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
      if (depth > BOT_DELEGATION_MAX_DEPTH) {
        return yield* Effect.fail(
          fail(
            `Delegation chains stop at ${BOT_DELEGATION_MAX_DEPTH} bots; do this part yourself.`,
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
      const id = `d${stableGatewayDigest(
        {
          from: caller.bot.threadId,
          turn: caller.turnId,
          requestId: input.requestId,
          to: target.id,
        },
        24,
      )}`;
      /**
       * Tells both bots and starts the target, or asks the user first. Every step has a fixed id,
       * so a retry repeats only what did not happen: a delegation whose first delivery failed
       * after it was saved is delivered when the bot asks again.
       */
      const deliver = (record: BotDelegationRecord) =>
        Effect.gen(function* () {
          const notice: BotDelegationNotice = {
            delegationId: record.id,
            fromBotId: caller.bot.id,
            toBotId: target.id,
            brief: record.brief,
            createdAt: record.createdAt,
          };
          yield* appendActivity({
            threadId: caller.bot.threadId,
            id: `synbot:delegation:${record.id}:from`,
            kind: BOT_DELEGATION_ACTIVITY_KIND,
            summary: `${target.name} is on it`,
            payload: notice,
          });
          yield* appendActivity({
            threadId: target.threadId,
            id: `synbot:delegation:${record.id}:to`,
            kind: BOT_DELEGATION_ACTIVITY_KIND,
            summary: `Message from ${caller.bot.name}`,
            payload: notice,
          });
          if (record.state === "awaiting-start") {
            yield* postCard({
              threadId: target.threadId,
              summary: `${caller.bot.name} asks ${target.name} to start`,
              card: {
                id: `synbot:card:start:${record.id}`,
                kind: "delegation-start",
                botId: target.id,
                title: `${caller.bot.name} asks ${target.name}: ${record.brief.slice(0, 300)}`,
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
          fromThreadId: caller.bot.threadId,
          fromTurnId: caller.turnId,
        })
        .pipe(Effect.mapError(toServiceError("Could not load delegations.")));
      if (caller.turnId !== null && siblings.length >= BOT_DELEGATIONS_PER_TURN) {
        return yield* Effect.fail(
          fail(`At most ${BOT_DELEGATIONS_PER_TURN} delegations per turn.`, "limit"),
        );
      }
      const now = isoNow();
      const parentRoot = caller.delegationId
        ? (yield* repository
            .getDelegation(caller.delegationId)
            .pipe(Effect.orElseSucceed(() => null)))?.rootId
        : undefined;
      const record: BotDelegationRecord = {
        id,
        requestId: `${caller.bot.threadId}:${caller.turnId ?? "none"}`,
        rootId: parentRoot ?? id,
        depth,
        chain: [...caller.chain, target.id],
        fromBotId: caller.bot.id,
        fromThreadId: caller.bot.threadId,
        fromTurnId: caller.turnId,
        toBotId: target.id,
        toThreadId: target.threadId,
        messageId: `${BOT_DELEGATION_MESSAGE_PREFIX}${id}`,
        brief: input.brief.trim().slice(0, BOT_BRIEF_MAX_LENGTH),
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

  const listDelegationsFor: BotServiceShape["listDelegationsFor"] = (caller) =>
    requireEnabled.pipe(
      Effect.andThen(repository.listRecentDelegations(RECENT_DELEGATIONS)),
      Effect.map((records) =>
        records
          .filter(
            (record) => record.fromBotId === caller.bot.id || record.toBotId === caller.bot.id,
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

  const reportFor = (records: readonly BotDelegationRecord[]) =>
    Effect.gen(function* () {
      const entries: DelegationReportEntry[] = [];
      for (const record of records) {
        const bot = yield* loadBot(record.toBotId).pipe(Effect.orElseSucceed(() => null));
        const tasks = [];
        for (const taskId of record.taskIds) {
          const item = yield* workItemOrNull(taskId);
          if (!item) continue;
          const shell = yield* workerShell(item);
          tasks.push({
            title: item.title,
            // An idle worker finished its turn; the Hub has not marked it accepted yet.
            state: item.state === "idle" ? "finished" : item.state,
            resultSummary: yield* taskOutcome(item),
            prUrl: shell?.lastKnownPr?.url ?? null,
            branch: shell?.branch ?? null,
            threadId: item.workerThreadId,
          });
        }
        entries.push({
          delegationId: record.id,
          botName: bot?.name ?? "A removed bot",
          state: record.state,
          resultSummary: record.resultSummary,
          tasks,
        });
      }
      return entries;
    });

  const deliverReport = (records: readonly BotDelegationRecord[]) =>
    Effect.gen(function* () {
      if (records.length === 0) return;
      const ids = records.map((record) => record.id).toSorted();
      const messageId = `${BOT_REPORT_MESSAGE_PREFIX}${stableGatewayDigest({ ids }, 24)}`;
      const requester = records[0]!;
      const now = isoNow();
      for (const record of records) {
        yield* repository.saveDelegation({
          ...record,
          reportedAt: now,
          reportMessageId: messageId,
          updatedAt: now,
        });
      }
      const fromBot = yield* loadBot(requester.fromBotId).pipe(Effect.orElseSucceed(() => null));
      const notice: BotReportNotice = {
        messageId,
        delegationIds: ids,
        entries: records.map((record) => ({
          delegationId: record.id,
          toBotId: record.toBotId,
          state: record.state,
          resultSummary: record.resultSummary,
        })),
        createdAt: now,
      };
      yield* appendActivity({
        threadId: requester.fromThreadId,
        id: `${messageId}:card`,
        kind: BOT_REPORT_ACTIVITY_KIND,
        summary:
          records.length === 1
            ? "Delegated work finished"
            : `${records.length} delegations finished`,
        payload: notice,
      }).pipe(Effect.catch(() => Effect.void));
      // A paused or removed requester keeps the report card but is not woken.
      if (!fromBot || fromBot.status === "paused") return;
      const entries = yield* reportFor(records);
      yield* startTurn({
        threadId: requester.fromThreadId,
        commandId: `${messageId}:start`,
        messageId,
        text: renderDelegationReport(entries),
      }).pipe(
        Effect.catch((error) =>
          Effect.logWarning("SynBot could not wake the requester with a report", {
            error: error.message,
          }),
        ),
      );
    });

  /** Where a delegation stands in the target bot's thread; `null` when that thread is gone. */
  const assessDelegation = (record: BotDelegationRecord, nowMs: number) =>
    Effect.gen(function* () {
      const shell = yield* threadShellOption(record.toThreadId);
      if (Option.isNone(shell)) return null;
      const turns = yield* projectionTurns
        .listByThreadId({ threadId: record.toThreadId })
        .pipe(Effect.orElseSucceed(() => []));
      const messages = yield* threadMessages(record.toThreadId);
      const items = yield* listItems(record.toBotId);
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
            // When multiple delegations run on the same bot, don't claim a wake that names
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

  const requesterShellOf = (record: BotDelegationRecord) => threadShellOrNull(record.fromThreadId);

  const saveAndPublishDelegation = (record: BotDelegationRecord) =>
    Effect.gen(function* () {
      yield* repository.saveDelegation(record);
      yield* publishDelegation(record);
    });

  const settleOne = (record: BotDelegationRecord, nowMs: number) =>
    Effect.gen(function* () {
      if (record.state === "awaiting-start" || BOT_DELEGATION_TERMINAL_STATES.has(record.state))
        return record;
      if (isAbandonedDelivery(record, yield* requesterShellOf(record))) {
        // The asker saw the delivery fail in its turn, so this is not reported again; settling it
        // stops the sweep re-reading it and the UI showing it as sent.
        const at = isoNow();
        const failed: BotDelegationRecord = {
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
        const failed: BotDelegationRecord = {
          ...record,
          state: "failed",
          resultSummary: "The bot's thread no longer exists.",
          settledAt: isoNow(),
          updatedAt: isoNow(),
        };
        yield* saveAndPublishDelegation(failed);
        return failed;
      }
      const { messages, items, result } = assessed;
      const state: BotDelegationRecord["state"] =
        result.state === "settled" ? (result.outcome ?? "completed") : result.state;
      const taskIds = result.itemIds.length > 0 ? result.itemIds : record.taskIds;
      if (state === record.state && taskIds.join() === record.taskIds.join()) return record;
      const lastReply = result.lastAssistantMessageId
        ? (messages.find((message) => message.id === result.lastAssistantMessageId)?.text ?? null)
        : null;
      const settled = result.state === "settled";
      const next: BotDelegationRecord = {
        ...record,
        state,
        taskIds,
        resultSummary: settled
          ? summarizeDelegationResult({
              lastReply,
              taskSummaries: yield* Effect.forEach(
                items.filter((item) => taskIds.includes(item.id)),
                (item) =>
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
  const evaluateDelegations: BotServiceShape["evaluateDelegations"] = (reason) =>
    Effect.gen(function* () {
      if (!isServerSynbotEnabled()) return;
      const pending = yield* repository.listActiveDelegations();
      if (relevantTo(pending, reason.threadId).length === 0) return;
      const entitled = yield* hasSynbotAccess;
      yield* settleLock.withPermits(1)(
        Effect.gen(function* () {
          const active = yield* repository.listActiveDelegations();
          if (active.length === 0) return;
          const nowMs = Date.now();
          const relevant = relevantTo(active, reason.threadId);
          const updated = new Map<string, BotDelegationRecord>();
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
          const groups = new Map<string, BotDelegationRecord[]>();
          for (const record of owed) {
            const key = settings?.recapMode === "task" ? record.id : record.requestId;
            groups.set(key, [...(groups.get(key) ?? []), record]);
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
              if (now.length > 0) yield* deliverReport(now);
              continue;
            }
            yield* deliverReport(records);
          }
        }),
      );
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("SynBot delegation evaluation failed", { cause: Cause.pretty(cause) }),
      ),
    );

  /**
   * Ends an open delegation: stops the target's turns for it and its tasks, then records the
   * end. `cancelled` is the user's Stop (nothing is reported, nobody is woken); `failed` is
   * reported to the asker like any failure. Callers hold `settleLock`, so a settle sweep that
   * read the record earlier cannot write it back over the end.
   */
  const endDelegation = (
    record: BotDelegationRecord,
    end:
      | { readonly state: "cancelled" }
      | { readonly state: "failed"; readonly resultSummary: string },
    visited: Set<string> = new Set(),
    options: { readonly cascade: boolean } = { cascade: true },
  ): Effect.Effect<BotDelegationRecord, BotServiceError> =>
    Effect.gen(function* () {
      if (visited.has(record.id)) return record;
      visited.add(record.id);
      let taskIds = record.taskIds;
      let assessedTurnIds: readonly string[] = [];
      if (record.state !== "awaiting-start") {
        const assessed = yield* assessDelegation(record, Date.now());
        if (assessed !== null) {
          assessedTurnIds = assessed.result.turnIds;
          // Only a turn of this delegation: the target may be busy with something else.
          const activeTurnId = assessed.shell.session?.activeTurnId ?? null;
          if (activeTurnId !== null && assessed.result.turnIds.includes(activeTurnId)) {
            yield* interruptThread(record.toThreadId, "cancel-delegation").pipe(
              Effect.catch(() => Effect.void),
            );
          }
          // The sweep fills task ids late: read them now, so a task started a moment ago stops.
          taskIds = [...new Set([...record.taskIds, ...assessed.result.itemIds])];
        }
        for (const taskId of taskIds) {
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
      // so downstream bots stop and cannot wake the cancelled bot later. `visited` collects every
      // delegation ended this way.
      if (end.state === "cancelled" && options.cascade) {
        const onward = yield* onwardDelegationsOf(record);
        for (const child of onward) {
          if (
            child.id === record.id ||
            visited.has(child.id) ||
            BOT_DELEGATION_TERMINAL_STATES.has(child.state)
          ) {
            continue;
          }
          // A child names the turn that handed it on. Only one that does not falls back to its
          // place in the chain: the same root, exactly one hop further. A deeper child of the
          // same root came from another branch that passed through this bot.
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
      const now = isoNow();
      const next: BotDelegationRecord = {
        ...record,
        state: end.state,
        taskIds,
        resultSummary: end.state === "failed" ? end.resultSummary : record.resultSummary,
        settledAt: now,
        // The user stopped it: nothing is reported back and nobody is woken.
        reportedAt: end.state === "cancelled" ? now : null,
        updatedAt: now,
      };
      yield* repository
        .saveDelegation(next)
        .pipe(Effect.mapError(toServiceError("Could not save the delegation.")));
      if (record.state === "awaiting-start") {
        yield* resolveCardSilently(
          record.toThreadId,
          `synbot:card:start:${record.id}`,
          "not-now",
          "Not now",
        );
      }
      yield* publishDelegation(next);
      return next;
    });

  const cancelDelegation: BotServiceShape["cancelDelegation"] = (input) =>
    Effect.gen(function* () {
      yield* requireAvailable;
      return yield* settleLock.withPermits(1)(
        Effect.gen(function* () {
          const record = yield* repository
            .getDelegation(input.delegationId)
            .pipe(Effect.mapError(toServiceError("Could not load the delegation.")));
          if (!record) return yield* Effect.fail(fail("Delegation was not found.", "not-found"));
          if (BOT_DELEGATION_TERMINAL_STATES.has(record.state)) return toDelegation(record);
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
  ) => {
    const resolution: BotCardResolution = { cardId, optionId, label, resolvedAt: isoNow() };
    return appendActivity({
      threadId,
      id: `${cardId}:resolved`,
      kind: BOT_CARD_RESOLVED_ACTIVITY_KIND,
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
          activity.kind === BOT_CARD_RESOLVED_ACTIVITY_KIND &&
          (activity.payload as { cardId?: unknown } | null)?.cardId === cardId,
      );
      const activity = activities.find(
        (entry) =>
          entry.kind === BOT_CARD_ACTIVITY_KIND &&
          (entry.payload as { id?: unknown } | null)?.id === cardId,
      );
      const card = activity ? decodeCard(activity.payload) : Option.none();
      if (Option.isNone(card)) return yield* Effect.fail(fail("Card was not found.", "not-found"));
      return { card: card.value, resolved };
    });

  const draftToBot = (draft: BotDraft, index: number, requestId: string) =>
    Effect.gen(function* () {
      const main = yield* repository.getMainProfile().pipe(Effect.orElseSucceed(() => null));
      const mainBot = main
        ? yield* loadBot(main.projectId).pipe(Effect.orElseSucceed(() => null))
        : null;
      const template = BOT_TEMPLATES.find(
        (entry) => entry.name.toLowerCase() === draft.name.toLowerCase(),
      );
      return yield* createBot({
        requestId: `${requestId}:${index}`,
        kind: "bot",
        name: draft.name,
        role: draft.role || template?.role || "",
        mascot: draft.mascot ?? template?.mascot ?? { shape: "circle", color: "#1a80fa" },
        instructions: draft.instructions ?? template?.instructions ?? "",
        scope: draft.scope,
        modelSelection: yield* defaultModel("economy", mainBot?.modelSelection),
        autonomy: "auto",
        pinnedSkills: [],
        pinned: false,
      });
    });

  const cardAction: BotServiceShape["cardAction"] = (input) =>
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
      const createdBotIds: ProjectId[] = [];
      switch (card.kind) {
        case "bot-suggestions":
        case "bot-proposal": {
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
            const bot = yield* draftToBot(draft, index, `synbot-card:${card.id}`);
            createdBotIds.push(bot.id);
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
                operation: "synbot.initialCommit",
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
      }
      yield* resolveCardSilently(input.threadId, card.id, option.id, option.label);
      return { cardId: card.id, optionId: option.id, createdBotIds };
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
      const takenNames = (yield* listBots()).map((bot) => bot.name);
      return {
        project,
        scan: suggestBotDrafts({
          projectId,
          projectName: project.title,
          topFolders,
          appsFolders,
          hasGitHubWorkflows,
          takenNames,
        }),
      };
    });

  const suggest: BotServiceShape["suggest"] = (input) =>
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
  ) =>
    snapshotQuery.getThreadDetailById(threadId).pipe(
      Effect.map((detail) => {
        if (Option.isNone(detail)) return baseId;
        const answers = new Map<string, unknown>();
        for (const activity of detail.value.activities) {
          if (activity.kind !== BOT_CARD_RESOLVED_ACTIVITY_KIND) continue;
          const payload = activity.payload as { cardId?: unknown; optionId?: unknown } | null;
          if (typeof payload?.cardId === "string") answers.set(payload.cardId, payload.optionId);
        }
        for (let attempt = 1; ; attempt += 1) {
          const candidate = attempt === 1 ? baseId : `${baseId}:${attempt}`;
          if (!answers.has(candidate)) return candidate;
          const dismissed = DISMISS_OPTION_IDS.has(String(answers.get(candidate)));
          if (freshAfter === "dismissed" && !dismissed) return candidate;
        }
      }),
      Effect.orElseSucceed(() => baseId),
    );

  const postSuggestionCard = (threadId: ThreadId, botId: ProjectId, projectId: ProjectId) =>
    Effect.gen(function* () {
      const { scan } = yield* scanProject(projectId);
      const cardId = yield* nextCardId(threadId, `synbot:card:suggest:${projectId}`);
      yield* postCard({
        threadId,
        summary: scan.message,
        card: {
          id: cardId,
          kind: "bot-suggestions",
          botId,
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

  const suggestForCaller: BotServiceShape["suggestForCaller"] = (input) =>
    Effect.gen(function* () {
      yield* requireEnabled;
      return yield* postSuggestionCard(
        input.caller.bot.threadId,
        input.caller.bot.id,
        input.projectId,
      );
    });

  const propose: BotServiceShape["propose"] = (input) =>
    Effect.gen(function* () {
      yield* requireEnabled;
      const cardId = yield* nextCardId(
        input.caller.bot.threadId,
        `synbot:card:propose:${stableGatewayDigest({ bot: input.caller.bot.id, draft: input.draft }, 20)}`,
        "dismissed",
      );
      yield* postCard({
        threadId: input.caller.bot.threadId,
        summary: `Save "${input.draft.name}" as a bot?`,
        card: {
          id: cardId,
          kind: "bot-proposal",
          botId: input.caller.bot.id,
          title: `Save "${input.draft.name}" as a bot?`,
          ...(input.reason ? { body: input.reason.slice(0, BOT_CARD_BODY_MAX_LENGTH) } : {}),
          options: [
            { id: "create:0", label: "Create bot", tone: "primary" },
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
          commandId: CommandId.makeUnsafe(`synbot-add-project:${projectId}`),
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

  const addProject: BotServiceShape["addProject"] = (input) =>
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
          input.caller.bot.threadId,
          `synbot:card:git-init:${stableGatewayDigest({ workspaceRoot }, 20)}`,
        );
        yield* postCard({
          threadId: input.caller.bot.threadId,
          summary: "Make it a Git repository?",
          card: {
            id: cardId,
            kind: "git-init",
            botId: input.caller.bot.id,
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

  const onProjectCreated: BotServiceShape["onProjectCreated"] = (projectId) =>
    Effect.gen(function* () {
      if (!isServerSynbotEnabled()) return;
      const project = yield* snapshotQuery.getProjectShellById(projectId);
      if (Option.isNone(project) || !isOrdinary(project.value)) return;
      const profiles = yield* repository.listProfiles();
      // Without bots there is nothing to link or suggest: skip the Alto check entirely.
      if (profiles.length === 0 || !(yield* hasSynbotAccess)) return;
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
        Effect.logWarning("SynBot could not process a new project", { cause: Cause.pretty(cause) }),
      ),
    );

  // ── Control over other chats ───────────────────────────────────────

  const fullControlFor: BotServiceShape["fullControlFor"] = (input) =>
    Effect.gen(function* () {
      if (!isServerSynbotEnabled()) return null;
      const settings = yield* getSettings();
      if (!settings.controlWithoutAsking) return null;
      const shell = yield* threadShellOption(input.callerThreadId);
      if (Option.isNone(shell)) return null;
      const turnId = shell.value.session?.activeTurnId ?? shell.value.latestTurn?.turnId ?? null;
      // Only a bot's own chat reaches the Alto check, inside resolveCaller.
      const caller = yield* resolveCaller({ threadId: input.callerThreadId, turnId }).pipe(
        Effect.orElseSucceed(() => null),
      );
      if (!caller || !caller.humanRooted) return null;
      return { botId: caller.bot.id, botName: caller.bot.name };
    });

  const noteControl: BotServiceShape["noteControl"] = (input) =>
    Effect.gen(function* () {
      if (!isServerSynbotEnabled() || input.callerThreadId === input.targetThreadId) return;
      const config = yield* projectAgentRepository.getConfigByCoordinatorThread(
        input.callerThreadId,
      );
      if (Option.isNone(config)) return;
      const profile = yield* repository.getProfile(config.value.projectId);
      if (!profile) return;
      if (!(yield* hasSynbotAccess)) return;
      // A bot steering its own task needs no label; the task card already says whose it is.
      const owned = yield* hubWorkRepository.findByWorker(input.targetThreadId);
      if (owned?.projectId === profile.projectId) return;
      const botName = config.value.coordinatorName;
      yield* appendActivity({
        threadId: input.targetThreadId,
        id: `synbot:control:${profile.projectId}:${input.targetThreadId}:${Date.now()}`,
        kind: BOT_CONTROL_ACTIVITY_KIND,
        summary: `From ${botName}`,
        payload: { botId: profile.projectId, botName, action: input.action, createdAt: isoNow() },
      });
    }).pipe(Effect.catch(() => Effect.void));

  const delegatedSources: BotServiceShape["delegatedSources"] = (messageId) =>
    Effect.gen(function* () {
      if (messageId.startsWith(BOT_DELEGATION_MESSAGE_PREFIX)) {
        const record = yield* repository
          .getDelegationByMessage(messageId)
          .pipe(Effect.mapError(toServiceError("Could not load the delegation.")));
        return record ? record.sourceMessages : null;
      }
      if (messageId.startsWith(BOT_REPORT_MESSAGE_PREFIX)) {
        const records = yield* repository
          .listDelegationsByReportMessage(messageId)
          .pipe(Effect.mapError(toServiceError("Could not load the report.")));
        if (records.length === 0) return null;
        return mergeSourceMessages(records);
      }
      return null;
    });

  const isBotProject: BotServiceShape["isBotProject"] = (projectId) =>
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
          fail("Turn on the merge proof in Settings → SynBot first.", "forbidden"),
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

  const mergeProof: BotServiceShape["mergeProof"] = (input) =>
    requireEnabled.pipe(
      Effect.andThen(computeProof(input.threadId)),
      Effect.map(({ proof }) => proof),
    );

  const merge: BotServiceShape["merge"] = (input) =>
    Effect.gen(function* () {
      yield* requireEnabled;
      const { service, input: prInput, detail, proof } = yield* computeProof(input.threadId);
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
      const after: BotMergeProof = {
        ...proof,
        state: result.mergeOutcome === "merged" ? "merged" : proof.state,
        ready: false,
      };
      return {
        outcome: result.mergeOutcome === "enqueued" ? ("enqueued" as const) : ("merged" as const),
        proof: after,
      };
    });

  const updateBranch: BotServiceShape["updateBranch"] = (input) =>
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
  const applyLocal: BotServiceShape["applyLocal"] = (input) =>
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

      const dirty = yield* run("synbot.applyLocal.status", ["status", "--porcelain"]);
      if (dirty.stdout.trim().length > 0) {
        return {
          outcome: "refused" as const,
          message:
            "The project checkout has uncommitted changes. Commit or stash them before applying.",
        };
      }
      const ancestry = yield* run(
        "synbot.applyLocal.ancestry",
        ["merge-base", "--is-ancestor", branch, "HEAD"],
        true,
      );
      if (ancestry.code === 0) {
        return { outcome: "uptodate" as const, message: "The branch is already applied." };
      }
      const verify = yield* run(
        "synbot.applyLocal.verify",
        ["rev-parse", "--verify", branch],
        true,
      );
      if (verify.code !== 0) {
        return { outcome: "refused" as const, message: `Branch ${branch} no longer exists.` };
      }
      const merged = yield* run("synbot.applyLocal.merge", ["merge", "--no-edit", branch], true);
      if (merged.code === 0) {
        return { outcome: "merged" as const };
      }
      // Leave the checkout exactly as found: a conflicted merge in progress is worse than none.
      const conflicts = yield* run(
        "synbot.applyLocal.conflicts",
        ["diff", "--name-only", "--diff-filter=U"],
        true,
      );
      const conflictingFiles = conflicts.stdout
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => line.length > 0);
      yield* run("synbot.applyLocal.abort", ["merge", "--abort"], true).pipe(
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

  const stopAll: BotServiceShape["stopAll"] = (input) =>
    Effect.gen(function* () {
      yield* requireAvailable;
      const only = input?.botId ?? null;
      const onlyTaskId = input?.taskId ?? null;
      if (only !== null) yield* requireBot(only);
      const interruptedSet = new Set<ThreadId>();
      const cancelledTaskIds: string[] = [];
      const cancelledDelegationIds: string[] = [];
      if (onlyTaskId !== null) {
        const item = yield* hubWorkRepository
          .get(onlyTaskId)
          .pipe(Effect.mapError(toServiceError("Could not load the task.")));
        // A task this host doesn't have (or another bot's) is refused, not reported as stopped.
        if (!item || (only !== null && item.projectId !== only)) {
          return yield* Effect.fail(fail("That task was not found.", "not-found"));
        }
        // A task that already ended needs no stop, and nothing is reported as stopped.
        if (item.workerThreadId && INTERRUPTIBLE_ITEM_STATES.has(item.state)) {
          yield* interruptThread(item.workerThreadId, "stop-all");
          interruptedSet.add(item.workerThreadId);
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
        if (record.settledAt !== null) {
          // Suppress already-settled-but-unreported delegations so the next sweep cannot wake
          // the requester right after Stop all.
          if (
            record.reportedAt === null &&
            (only === null || record.toBotId === only || record.fromBotId === only)
          ) {
            yield* settleLock
              .withPermits(1)(
                Effect.gen(function* () {
                  const latest = yield* repository
                    .getDelegation(record.id)
                    .pipe(Effect.orElseSucceed(() => null));
                  if (!latest || latest.reportedAt !== null) return;
                  const now = isoNow();
                  yield* repository
                    .saveDelegation({ ...latest, reportedAt: now, updatedAt: now })
                    .pipe(Effect.catch(() => Effect.void));
                }),
              )
              .pipe(Effect.catch(() => Effect.void));
          }
          continue;
        }
        // One bot stops the work handed to it; what it handed to others keeps going. Stop all
        // ends everything, so it may follow each hand-off down its chain.
        if (only !== null && record.toBotId !== only) continue;
        if (cancelledDelegationIds.includes(record.id)) continue;
        const ended = new Set<string>();
        yield* settleLock
          .withPermits(1)(
            Effect.gen(function* () {
              const latest = yield* repository
                .getDelegation(record.id)
                .pipe(Effect.mapError(toServiceError("Could not load the delegation.")));
              if (!latest || BOT_DELEGATION_TERMINAL_STATES.has(latest.state)) return;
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
      for (const bot of yield* listBots()) {
        if (only !== null && bot.id !== only) continue;
        const shell = yield* threadShellOption(bot.threadId);
        if (
          Option.isSome(shell) &&
          shell.value.session?.activeTurnId &&
          !interruptedSet.has(bot.threadId)
        ) {
          yield* interruptThread(bot.threadId, "stop-all").pipe(Effect.catch(() => Effect.void));
          interruptedSet.add(bot.threadId);
        }
        for (const item of yield* listItems(bot.id)) {
          if (item.workerThreadId && INTERRUPTIBLE_ITEM_STATES.has(item.state)) {
            if (!interruptedSet.has(item.workerThreadId)) {
              yield* interruptThread(item.workerThreadId, "stop-all").pipe(
                Effect.catch(() => Effect.void),
              );
              interruptedSet.add(item.workerThreadId);
            }
          } else if (item.state === "queued") {
            yield* hubWork.cancel({ workItemId: item.id, queuedOnly: true }, USER).pipe(
              Effect.tap(() => Effect.sync(() => cancelledTaskIds.push(item.id))),
              Effect.catch(() => Effect.void),
            );
          }
        }
      }
      return {
        interruptedThreadIds: [...interruptedSet],
        cancelledTaskIds,
        cancelledDelegationIds,
      };
    });

  // ── Reactions and read marks ───────────────────────────────────────

  /** The bot whose chat is `threadId`, without the entitlement check of `botForThread`. */
  const requireBotThread = (threadId: ThreadId) =>
    Effect.gen(function* () {
      const config = yield* projectAgentRepository
        .getConfigByCoordinatorThread(threadId)
        .pipe(Effect.mapError(toServiceError("Could not load the chat.")));
      const profile = Option.isSome(config) ? yield* loadProfile(config.value.projectId) : null;
      if (!profile) return yield* Effect.fail(fail("That chat is not a bot chat.", "not-found"));
      return profile;
    });

  const react: BotServiceShape["react"] = (input) =>
    Effect.gen(function* () {
      yield* requireAvailable;
      if (!isReactionEmoji(input.emoji)) {
        return yield* Effect.fail(fail("A reaction is a single emoji.", "invalid"));
      }
      yield* requireBotThread(input.threadId);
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
      const reactions: BotMessageReactions = {
        ...key,
        emoji: emoji.slice(0, BOT_MESSAGE_REACTIONS_MAX),
      };
      if (change.kind !== "unchanged") yield* publish({ type: "reactions-updated", reactions });
      return reactions;
    });

  /** Runs `write`, then reads the bot back, publishes it and returns it. */
  const writeThenPublishBot = <E>(botId: ProjectId, write: Effect.Effect<void, E>) =>
    Effect.gen(function* () {
      yield* write;
      const bot = yield* requireBot(botId);
      yield* publish({ type: "bot-upserted", bot });
      return bot;
    });

  const markRead: BotServiceShape["markRead"] = (input) =>
    Effect.gen(function* () {
      yield* requireAvailable;
      yield* requireBot(input.botId);
      return yield* writeThenPublishBot(
        input.botId,
        repository
          .putReadMark({ projectId: input.botId, readAt: isoNow(), markedUnread: input.unread })
          .pipe(Effect.mapError(toServiceError("Could not save the read mark."))),
      );
    });

  // ── Approval rules ─────────────────────────────────────────────────
  //
  // "Always allow for <bot>" (docs/plans/synbot.md): a rule is one exact command of one bot. A
  // command approval in the bot's chat or one of its task threads whose command equals a rule
  // (after trimming, nothing else) is approved once without asking, with a line in the thread.
  // The exact command comes from the provider's `request.opened` event, never from the client
  // or the activity's display text; the request reaches the thread as its `approval.requested`
  // activity, which may come first or second. Both are joined here, in memory: a request
  // pending across a server restart has no live provider callback left to answer anyway.

  interface PendingRuleRequest {
    /** The bot whose thread asked, once the provider event said it is a rule's kind. */
    botId: ProjectId | null;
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
      botId: null,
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
  const forgetRuleRequestsOf = (botId: ProjectId) => {
    for (const [key, entry] of ruleRequests) {
      if (entry.botId === botId) ruleRequests.delete(key);
    }
  };

  /** The bot whose chat, or whose task's worker thread, `threadId` is; null otherwise. */
  const ruleBotForThread = (threadId: ThreadId) =>
    Effect.gen(function* () {
      if (!isServerSynbotEnabled()) return null;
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

  /** Answers the request once when both halves arrived and the bot has a rule for its command. */
  const applyRule = (threadId: ThreadId, requestId: string) =>
    Effect.gen(function* () {
      const key = ruleRequestKey(threadId, requestId);
      const entry = ruleRequests.get(key);
      if (!entry || entry.claimed || !entry.requested) return;
      const { botId, command } = entry;
      if (botId === null || command === null) return;
      // Claimed before anything waits, so the other half arriving meanwhile does not answer too.
      entry.claimed = true;
      if (!isServerSynbotEnabled() || !(yield* hasSynbotAccess)) {
        entry.claimed = false;
        return;
      }
      const allowed = yield* repository
        .hasRule({ projectId: botId, kind: "command", command })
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
          commandId: CommandId.makeUnsafe(`synbot:rule:${threadId}:${requestId}`),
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
      const config = yield* configOption(botId);
      const botName = Option.isSome(config) ? config.value.coordinatorName : "The bot";
      const notice: BotRuleAllowedNotice = {
        botId,
        botName,
        command,
        requestId: ApprovalRequestId.makeUnsafe(requestId),
        createdAt,
      };
      yield* appendActivity({
        threadId,
        id: `synbot:rule:${threadId}:${requestId}`,
        kind: BOT_RULE_ALLOWED_ACTIVITY_KIND,
        summary: `Allowed by a rule: ${command}`,
        payload: notice,
        turnId: entry.turnId,
      }).pipe(Effect.catch(() => Effect.void));
    });

  const noteApprovalOpened: BotServiceShape["noteApprovalOpened"] = (input) =>
    Effect.gen(function* () {
      if (!isServerSynbotEnabled()) return;
      const command = ruleCommandOf(input);
      if (command === null) return;
      const botId = yield* ruleBotForThread(input.threadId);
      if (botId === null) return;
      const entry = ruleRequestEntry(ruleRequestKey(input.threadId, input.requestId));
      entry.botId = botId;
      entry.command = command;
      yield* applyRule(input.threadId, input.requestId);
    }).pipe(Effect.catchCause(() => Effect.void));

  const noteApprovalRequested: BotServiceShape["noteApprovalRequested"] = (input) =>
    Effect.gen(function* () {
      if (!isServerSynbotEnabled()) return;
      const entry = ruleRequestEntry(ruleRequestKey(input.threadId, input.requestId));
      entry.requested = true;
      entry.turnId = input.turnId;
      entry.lifecycleGeneration = input.lifecycleGeneration;
      yield* applyRule(input.threadId, input.requestId);
    }).pipe(Effect.catchCause(() => Effect.void));

  const noteApprovalResolved: BotServiceShape["noteApprovalResolved"] = (input) =>
    Effect.sync(() => {
      ruleRequests.delete(ruleRequestKey(input.threadId, input.requestId));
    });

  const addRule: BotServiceShape["addRule"] = (input) =>
    Effect.gen(function* () {
      yield* requireEnabled;
      const entry = ruleRequests.get(ruleRequestKey(input.threadId, input.requestId));
      if (!entry || entry.botId === null || entry.command === null) {
        return yield* Effect.fail(
          fail(
            "Only a command a bot is waiting to run can become a rule. Approve or deny it instead.",
            "invalid",
          ),
        );
      }
      // The thread must still be that bot's (a removed bot leaves nothing to allow).
      const botId = yield* ruleBotForThread(input.threadId);
      if (botId !== entry.botId) {
        return yield* Effect.fail(fail("This thread no longer belongs to the bot.", "conflict"));
      }
      const current = yield* requireBot(botId);
      const rules = current.rules ?? [];
      if (
        rules.length >= BOT_RULES_MAX &&
        !rules.some((rule) => rule.kind === "command" && rule.command === entry.command)
      ) {
        return yield* Effect.fail(
          fail(`A bot can hold ${BOT_RULES_MAX} rules. Remove one first.`, "limit"),
        );
      }
      // The user answers this request themselves now; a rule never answers it as well.
      entry.claimed = true;
      return yield* writeThenPublishBot(
        botId,
        repository
          .addRule({
            projectId: botId,
            kind: "command",
            command: entry.command,
            createdAt: isoNow(),
          })
          .pipe(Effect.mapError(toServiceError("Could not save the rule."))),
      );
    });

  const removeRule: BotServiceShape["removeRule"] = (input) =>
    Effect.gen(function* () {
      // Taking a permission back never needs an entitlement.
      yield* requireAvailable;
      yield* requireBot(input.botId);
      return yield* writeThenPublishBot(
        input.botId,
        repository
          .removeRule({ projectId: input.botId, kind: "command", command: input.command })
          .pipe(Effect.mapError(toServiceError("Could not remove the rule."))),
      );
    });

  // ── Stream ─────────────────────────────────────────────────────────

  /**
   * The live SynBot stream. On a host that requires Alto it ends with `subscription-required`
   * as soon as access is gone: on sign-out or account deletion, when any billing read or check
   * finds no grant, and at the latest on its own periodic re-check.
   */
  const streamEvents: BotServiceShape["streamEvents"] = () =>
    Stream.unwrap(
      Effect.gen(function* () {
        const revoked = yield* Deferred.make<void, BotServiceError>();
        const revoke = () =>
          Deferred.doneUnsafe(
            revoked,
            Effect.fail(fail(SYNBOT_SUBSCRIPTION_REQUIRED_MESSAGE, "subscription-required")),
          );
        if (requiresServerSynbotAlto()) {
          // Listen before the admission check, so a sign-out during it is not missed. The
          // host's one re-check loop below reaches this stream through the same set.
          const unsubscribe = onServerAltoAccessRevoked((dir) => {
            if (dir === credentialDir) revoke();
          });
          openStreamRevokers.add(revoke);
          yield* Effect.addFinalizer(() =>
            Effect.sync(() => {
              unsubscribe();
              openStreamRevokers.delete(revoke);
            }),
          );
        }
        yield* requireEnabled;
        const liveQueue = yield* Queue.bounded<BotStreamEvent, Cause.Done>(256);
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

  // One Alto re-check for the whole host while any SynBot stream is open, however many there
  // are: a lapse found here ends them all.
  if (isServerSynbotEnabled()) {
    yield* Effect.gen(function* () {
      for (;;) {
        yield* Effect.sleep(STREAM_ALTO_RECHECK_MS);
        if (openStreamRevokers.size === 0 || !requiresServerSynbotAlto()) continue;
        if (yield* hasSynbotAccess) continue;
        for (const revoke of [...openStreamRevokers]) revoke();
      }
    }).pipe(Effect.forkScoped);
  }

  // Hub task updates of bot Hubs become bot task events (and may change a bot's status).
  if (isServerSynbotEnabled()) {
    yield* projectAgent.streamWorkItemEvents().pipe(
      Stream.runForEach((event) =>
        isBotProject(event.projectId).pipe(
          Effect.flatMap((isBot) =>
            isBot
              ? publish({
                  type: "task-upserted",
                  botId: event.projectId,
                  task: event.workItem,
                }).pipe(Effect.andThen(refreshBotStatus(event.projectId)))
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
    isBotProject,
    evaluateDelegations,
    onProjectCreated,
    refreshThread: (threadId: ThreadId) =>
      projectAgentRepository.getConfigByCoordinatorThread(threadId).pipe(
        Effect.flatMap((config) =>
          Option.isSome(config) ? refreshBotStatus(config.value.projectId) : Effect.void,
        ),
        Effect.catch(() => Effect.void),
      ),
    noteApprovalOpened,
    noteApprovalRequested,
    noteApprovalResolved,
  } satisfies BotServiceShape;
});

export const BotServiceLive = Layer.effect(BotService, make);
