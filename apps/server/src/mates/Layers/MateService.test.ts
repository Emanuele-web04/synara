import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  ApprovalRequestId,
  AutomationId,
  MATE_CARD_RESOLVED_ACTIVITY_KIND,
  MATE_RULE_ALLOWED_ACTIVITY_KIND,
  MATE_DELEGATION_MESSAGE_PREFIX,
  MateCard,
  MateMascotColor,
  MateScope,
  MATE_MASCOT_SHAPES,
  MATE_MAX_CONCURRENT_WORKERS,
  MATE_PARALLEL_TASKS_MAX,
  MatesSnapshot,
  MATE_REPORT_MESSAGE_PREFIX,
  DEFAULT_PROJECT_AGENT_LIMITS,
  DEFAULT_SERVER_SETTINGS,
  MessageId,
  ProjectId,
  ThreadId,
  TurnId,
  type HubWorkRecord,
  type ModelSelection,
  type OrchestrationCommand,
  type ProjectAgentConfig,
} from "@synara/contracts";
import { Deferred, Effect, Fiber, Layer, Option, Schema, Stream } from "effect";
import { TestClock } from "effect/testing";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import { beforeEach, vi } from "vitest";

import { makeMateTools } from "../../agentGateway/mateTools.ts";
import type { ToolContext } from "../../agentGateway/toolRuntime.ts";
import { ServerConfig } from "../../config.ts";
import { GitCommandError } from "../../git/Errors.ts";
import { GitCore } from "../../git/Services/GitCore.ts";
import { GitHubCli } from "../../git/Services/GitHubCli.ts";
import { GitManager } from "../../git/Services/GitManager.ts";
import {
  TextGeneration,
  type MemoryNotesExtractionInput,
  type MemoryNotesExtractionResult,
} from "../../git/Services/TextGeneration.ts";
import { OrchestrationEngineService } from "../../orchestration/Services/OrchestrationEngine.ts";
import { ProjectionSnapshotQuery } from "../../orchestration/Services/ProjectionSnapshotQuery.ts";
import {
  makeMateCoordinatorLookup,
  MateRepositoryLive,
} from "../../persistence/Layers/MateRepository.ts";
import { HubWorkRepositoryLive } from "../../persistence/Layers/HubWorkRepository.ts";
import { ProjectAgentRepositoryLive } from "../../persistence/Layers/ProjectAgentRepository.ts";
import { QueuedTurnPromotionRepositoryLive } from "../../persistence/Layers/QueuedTurnPromotions.ts";
import { ProjectionThreadMessageRepositoryLive } from "../../persistence/Layers/ProjectionThreadMessages.ts";
import {
  makeSqlitePersistenceLive,
  SqlitePersistenceMemory,
} from "../../persistence/Layers/Sqlite.ts";
import { MateRepository } from "../../persistence/Services/MateRepository.ts";
import { HubWorkRepository } from "../../persistence/Services/HubWorkRepository.ts";
import { ProjectAgentRepository } from "../../persistence/Services/ProjectAgentRepository.ts";
import { ProjectionTurnRepository } from "../../persistence/Services/ProjectionTurns.ts";
import { ProjectionThreadMessageRepository } from "../../persistence/Services/ProjectionThreadMessages.ts";
import { QueuedTurnPromotionRepository } from "../../persistence/Services/QueuedTurnPromotions.ts";
import { ProjectAgentService } from "../../projectAgent/Services/ProjectAgentService.ts";
import { ProviderHealth } from "../../provider/Services/ProviderHealth.ts";
import { PullRequestService } from "../../pullRequests/Services/PullRequestService.ts";
import { ServerSettingsService } from "../../serverSettings.ts";
import { MateService, type MateServiceShape } from "../Services/MateService.ts";
import { SHIP_CARD_WAITING_NOTE } from "../taskPullRequest.ts";
import { MateServiceLive } from "./MateService.ts";

/**
 * The Alto gate as these tests see it. A Vitest worker has no desktop flavor, which the real gate
 * treats as a host that requires Alto; tests run as a free host unless they say otherwise, and
 * count the entitlement checks that reach the Account API.
 */
const gate = vi.hoisted(() => ({
  requiresAlto: false,
  granted: true,
  checks: 0,
  /** While set, every entitlement check waits for it, as a slow Account API would. */
  hold: null as Promise<void> | null,
  /** Listeners for a lost grant; `revoke()` tells them all, as a sign-out would. */
  listeners: new Set<() => void>(),
  revoke() {
    for (const listener of [...this.listeners]) listener();
  },
}));
vi.mock("../matesGate.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../matesGate.ts")>();
  return {
    ...actual,
    requiresServerAlto: () => gate.requiresAlto,
    onServerAltoAccessRevoked: (listener: () => void) => {
      gate.listeners.add(listener);
      return () => gate.listeners.delete(listener);
    },
    altoRefusal: (
      message: string,
      reason: import("../matesGate").AltoDecision = gate.granted ? "signed-out" : "not-subscribed",
    ) => actual.altoRefusal(message, reason),
    checkServerAltoDecision: async () => {
      gate.checks += 1;
      if (gate.hold) await gate.hold;
      return gate.granted ? "pro" : "not-subscribed";
    },
    checkServerAltoAccess: async () => {
      if (!gate.requiresAlto) return true;
      gate.checks += 1;
      if (gate.hold) await gate.hold;
      return gate.granted;
    },
  };
});

beforeEach(() => {
  gate.requiresAlto = false;
  gate.granted = true;
  gate.checks = 0;
  gate.hold = null;
  gate.listeners.clear();
});

const now = "2026-11-05T10:00:00.000Z";
const model = { provider: "codex", model: "gpt-6-luna" } as unknown as ModelSelection;

interface Fixture {
  readonly projectId: ProjectId;
  readonly threadId: ThreadId;
  readonly name: string;
  readonly kind: "main" | "mate";
  readonly autonomy?: "auto" | "ask";
}

const MAIN: Fixture = {
  projectId: ProjectId.makeUnsafe("mate-main"),
  threadId: ThreadId.makeUnsafe("thread-main"),
  name: "SynMate",
  kind: "main",
};
const FRONTEND: Fixture = {
  projectId: ProjectId.makeUnsafe("mate-frontend"),
  threadId: ThreadId.makeUnsafe("thread-frontend"),
  name: "Frontend",
  kind: "mate",
};
const QA: Fixture = {
  projectId: ProjectId.makeUnsafe("mate-qa"),
  threadId: ThreadId.makeUnsafe("thread-qa"),
  name: "QA",
  kind: "mate",
  autonomy: "ask",
};

/** Mutable world the mocks read: turns, messages and shells per thread. */
function makeWorld() {
  const dispatched: OrchestrationCommand[] = [];
  const turns = new Map<string, Array<Record<string, unknown>>>();
  const messages = new Map<string, Array<Record<string, unknown>>>();
  const shells = new Map<string, Record<string, unknown>>();
  /** Activities the projection holds per thread besides the ones the service appended. */
  const activities = new Map<string, Array<Record<string, unknown>>>();
  /** Every whole-thread detail read (messages and activities), by thread, in order. */
  const detailReads: string[] = [];
  for (const fixture of [MAIN, FRONTEND, QA]) {
    shells.set(fixture.threadId, {
      id: fixture.threadId,
      projectId: fixture.projectId,
      runtimeMode: "approval-required",
      interactionMode: "default",
      session: null,
      latestTurn: null,
      lastKnownPr: null,
    });
    turns.set(fixture.threadId, []);
    messages.set(fixture.threadId, []);
  }
  /** Holds the settle sweep inside its read of one thread's turns, to order it against Stop. */
  const gate: {
    current: {
      readonly threadId: ThreadId;
      readonly reached: Deferred.Deferred<void>;
      readonly release: Deferred.Deferred<void>;
    } | null;
  } = { current: null };
  /** Turn starts fail while set, as when the engine cannot take the command. */
  const failTurnStarts = { current: false };
  const failInterrupts = { current: false };
  /**
   * The projection's pending turn start per thread: one slot, as in ProjectionTurns. Dispatched
   * turn starts fill it only while `projectPendingStarts` is set; a test clears it the way a
   * provider turn that starts running does.
   */
  const pendingStarts = new Map<string, string>();
  const projectPendingStarts = { current: false };
  /** What each Hub configure call asked for, and the options the caller passed. */
  const configureCalls: Array<{
    readonly coordinatorModelSelection: ModelSelection;
    readonly options: unknown;
  }> = [];
  /**
   * A finished task's Git and GitHub side, all mocked (nothing reaches a real remote): its
   * worktree as git reads it, the Git actions Synara ran, the pull request as GitHub reports it
   * (null: GitHub cannot be read) and the pull request actions asked of it.
   */
  const github = {
    status: {
      isRepo: true,
      branch: "fix-picker",
      isDefaultBranch: false,
      upstreamRef: null as string | null,
      hasOriginRemote: true,
      hasWorkingTreeChanges: false,
      aheadCount: 2,
    },
    /** `git remote` in the task's worktree. */
    remotes: ["origin"] as string[],
    /** `git status` fails in the task's worktree (it was deleted or broken). */
    statusFails: false,
    signedIn: true,
    stackedActions: [] as Array<Record<string, unknown>>,
    stackedActionPrIsDraft: undefined as boolean | undefined,
    detail: null as Record<string, unknown> | null,
    diffs: 0,
    prActions: [] as Array<Record<string, unknown>>,
  };
  /** Project shells by id, and the workspace roots that are Git repositories. */
  const projects = new Map<
    string,
    { id: ProjectId; title: string; workspaceRoot: string; kind: "project" }
  >();
  const repos = new Set<string>();
  const workspaceBranches = new Map<string, { branch: string; upstreamRef: string | null }>();
  const workspaceGitCalls: Array<{ operation: string; args: readonly string[]; cwd: string }> = [];
  /** Every memory review the text model was asked for, and what it answers. */
  const memoryReviews: MemoryNotesExtractionInput[] = [];
  const memoryAnswer: { current: MemoryNotesExtractionResult["notes"] } = { current: [] };
  /** What reached the Hub's remember path, with who asked. */
  const remembered: Array<{ readonly input: unknown; readonly principal: unknown }> = [];
  return {
    projects,
    repos,
    workspaceBranches,
    workspaceGitCalls,
    configureCalls,
    github,
    memoryReviews,
    memoryAnswer,
    remembered,
    dispatched,
    turns,
    messages,
    shells,
    activities,
    detailReads,
    gate,
    failTurnStarts,
    failInterrupts,
    pendingStarts,
    projectPendingStarts,
  };
}

type World = ReturnType<typeof makeWorld>;

function makeLayer(
  world: World,
  persistence:
    | typeof SqlitePersistenceMemory
    | ReturnType<typeof makeSqlitePersistenceLive> = SqlitePersistenceMemory,
) {
  const snapshot = Layer.succeed(ProjectionSnapshotQuery, {
    getThreadShellById: (threadId: ThreadId) =>
      Effect.succeed(Option.fromNullishOr(world.shells.get(threadId)) as never),
    getThreadDetailWithoutActivitiesById: (threadId: ThreadId) =>
      Effect.succeed(
        Option.some({ id: threadId, messages: world.messages.get(threadId) ?? [] }) as never,
      ),
    getThreadDetailById: (threadId: ThreadId) =>
      Effect.sync(() => {
        world.detailReads.push(threadId);
        return Option.some({
          id: threadId,
          messages: world.messages.get(threadId) ?? [],
          // The activities the service appended to this thread, as the projection would hold them.
          activities: [
            ...(world.activities.get(threadId) ?? []),
            ...world.dispatched.flatMap((command) =>
              command.type === "thread.activity.append" && command.threadId === threadId
                ? [command.activity]
                : [],
            ),
          ],
        }) as never;
      }),
    getProjectShellById: (projectId: ProjectId) =>
      Effect.succeed(Option.fromNullishOr(world.projects.get(projectId)) as never),
    getProjectShellsByIds: (projectIds: readonly ProjectId[]) =>
      Effect.succeed(
        projectIds.flatMap((projectId) => {
          const project = world.projects.get(projectId);
          return project ? [project] : [];
        }) as never,
      ),
    getThreadShellsByIds: (threadIds: readonly string[]) =>
      Effect.succeed(threadIds.flatMap((id) => world.shells.get(id) ?? []) as never),
    getShellSnapshot: () => Effect.succeed({ projects: [], threads: [], spaces: [] } as never),
  } as unknown as ProjectionSnapshotQuery["Service"]);
  const turnsLayer = Layer.succeed(ProjectionTurnRepository, {
    listByThreadId: (input: { threadId: string }) =>
      Effect.gen(function* () {
        const gate = world.gate.current;
        if (gate && gate.threadId === input.threadId) {
          yield* Deferred.succeed(gate.reached, undefined);
          yield* Deferred.await(gate.release);
        }
        return world.turns.get(input.threadId) ?? [];
      }),
    getPendingTurnStartByThreadId: (input: { threadId: string }) =>
      Effect.sync(() => {
        const messageId = world.pendingStarts.get(input.threadId);
        return messageId === undefined
          ? Option.none()
          : Option.some({ threadId: input.threadId, messageId } as never);
      }),
    getByTurnId: (input: { threadId: string; turnId: string }) =>
      Effect.succeed(
        Option.fromNullishOr(
          (world.turns.get(input.threadId) ?? []).find(
            (turn) => turn.turnId === input.turnId,
          ) as never,
        ),
      ),
  } as unknown as ProjectionTurnRepository["Service"]);
  const engine = Layer.succeed(OrchestrationEngineService, {
    dispatch: (command: OrchestrationCommand) =>
      (command.type === "thread.turn.start" && world.failTurnStarts.current) ||
      (command.type === "thread.turn.interrupt" && world.failInterrupts.current)
        ? Effect.fail({ _tag: "EngineUnavailable", message: "The engine is busy." })
        : Effect.sync(() => {
            world.dispatched.push(command);
            // As the projector does: an imported message lands in the thread.
            if (command.type === "thread.messages.import") {
              for (const message of command.messages) {
                world.messages.get(command.threadId)?.push({
                  id: message.messageId,
                  role: message.role,
                  text: message.text,
                  turnId: null,
                  streaming: false,
                  createdAt: message.createdAt,
                  updatedAt: message.updatedAt,
                });
              }
            }
            if (command.type === "thread.turn.start" && world.projectPendingStarts.current) {
              world.pendingStarts.set(command.threadId, command.message.messageId);
            }
            return { sequence: world.dispatched.length };
          }),
  } as unknown as OrchestrationEngineService["Service"]);
  const projectAgent = Layer.effect(
    ProjectAgentService,
    Effect.gen(function* () {
      const configs = yield* ProjectAgentRepository;
      return {
        // Saves the new engine on the config, as the Hub's configure does.
        configure: (
          input: { projectId: ProjectId; coordinatorModelSelection: ModelSelection },
          _principal: unknown,
          options: unknown,
        ) =>
          Effect.gen(function* () {
            world.configureCalls.push({
              coordinatorModelSelection: input.coordinatorModelSelection,
              options,
            });
            const config = yield* configs.getConfig(input.projectId);
            if (Option.isNone(config)) return;
            yield* configs.saveConfig(
              {
                ...config.value,
                coordinatorModelSelection: input.coordinatorModelSelection,
                revision: config.value.revision + 1,
              },
              config.value.revision,
            );
          }).pipe(Effect.orDie),
        // The Hub work service's view: each mate chat coordinates its own Hub.
        resolvePrincipalForThread: (threadId: ThreadId) =>
          Effect.succeed(
            (() => {
              const fixture = [MAIN, FRONTEND, QA].find((entry) => entry.threadId === threadId);
              return fixture
                ? { kind: "coordinator", threadId, projectId: fixture.projectId }
                : { kind: "user" };
            })(),
          ),
        assertCallerMayCreateThreadInProject: () => Effect.void,
        notifyWorkItemChanged: () => Effect.void,
        remember: (input: unknown, principal: unknown) =>
          Effect.sync(() => {
            world.remembered.push({ input, principal });
            return { path: "memory/note.md", updated: true, deduplicated: false };
          }),
        streamWorkItemEvents: () => Stream.never,
        linkProject: () => Effect.void,
        unlinkProject: () => Effect.void,
        pauseGroup: () => Effect.void,
      } as unknown as ProjectAgentService["Service"];
    }),
  );
  return MateServiceLive.pipe(
    Layer.provide(snapshot),
    Layer.provide(turnsLayer),
    Layer.provide(engine),
    Layer.provide(projectAgent),
    Layer.provide(
      Layer.succeed(ServerSettingsService, {
        getSettings: Effect.succeed(DEFAULT_SERVER_SETTINGS),
      } as unknown as ServerSettingsService["Service"]),
    ),
    Layer.provide(
      Layer.succeed(ProviderHealth, {
        getStatuses: Effect.succeed([]),
        refresh: Effect.succeed([]),
      } as unknown as ProviderHealth["Service"]),
    ),
    Layer.provide(
      Layer.succeed(GitCore, {
        readBranchContext: (cwd: string) =>
          Effect.succeed({
            isRepo: world.repos.has(cwd),
            branch: null,
            upstreamRef: null,
            ...world.workspaceBranches.get(cwd),
          }),
        statusDetails: (cwd: string) =>
          world.github.statusFails
            ? Effect.fail(
                new GitCommandError({
                  operation: "statusDetails",
                  command: "git status",
                  cwd,
                  detail: "not a git repository",
                }),
              )
            : Effect.sync(() => world.github.status),
        execute: (input: { operation: string; args: readonly string[]; cwd: string }) =>
          Effect.sync(() => {
            if (input.operation.startsWith("MateService.workspace"))
              world.workspaceGitCalls.push(input);
            return {
              code: 0,
              stdout:
                input.args[0] === "remote"
                  ? world.github.remotes.join("\n")
                  : input.operation === "MateService.workspaceStatus" &&
                      world.github.status.hasWorkingTreeChanges
                    ? "?? private-file.txt\0"
                    : "",
              stderr: "",
            };
          }),
      } as unknown as GitCore["Service"]),
    ),
    Layer.provide(
      Layer.succeed(GitManager, {
        runStackedAction: (input: { readonly threadId?: string }) =>
          Effect.sync(() => {
            world.github.stackedActions.push(input as Record<string, unknown>);
            return {
              action: "create_pr",
              branch: { status: "skipped_not_requested" },
              commit: { status: "skipped_not_requested" },
              push: { status: "pushed", branch: "fix-picker" },
              pr: {
                status: "created",
                number: 12,
                title: "Task work-a",
                url: "https://github.com/o/r/pull/12",
                baseBranch: "main",
                headBranch: "fix-picker",
                isDraft: world.github.stackedActionPrIsDraft,
              },
            };
          }),
      } as unknown as GitManager["Service"]),
    ),
    Layer.provide(
      Layer.succeed(GitHubCli, {
        getViewerLogin: () =>
          world.github.signedIn ? Effect.succeed("octocat") : Effect.fail(new Error("gh")),
      } as unknown as GitHubCli["Service"]),
    ),
    Layer.provide(
      Layer.succeed(PullRequestService, {
        detail: () =>
          world.github.detail ? Effect.succeed(world.github.detail) : Effect.fail("offline"),
        diff: () =>
          Effect.sync(() => {
            world.github.diffs += 1;
            return { patch: "", truncated: false };
          }),
        action: (input: Record<string, unknown>) =>
          Effect.sync(() => {
            world.github.prActions.push(input);
            return { mergeOutcome: "merged" };
          }),
      } as unknown as PullRequestService["Service"]),
    ),
    Layer.provide(
      Layer.succeed(TextGeneration, {
        extractMemoryNotes: (input: MemoryNotesExtractionInput) =>
          Effect.sync(() => {
            world.memoryReviews.push(input);
            return { notes: world.memoryAnswer.current };
          }),
      } as unknown as TextGeneration["Service"]),
    ),
    Layer.provideMerge(MateRepositoryLive),
    Layer.provideMerge(ProjectAgentRepositoryLive),
    Layer.provideMerge(HubWorkRepositoryLive),
    Layer.provideMerge(QueuedTurnPromotionRepositoryLive),
    Layer.provideMerge(ProjectionThreadMessageRepositoryLive),
    Layer.provideMerge(persistence),
    Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "mates-" })),
    Layer.provideMerge(NodeServices.layer),
  );
}

const seed = Effect.gen(function* () {
  const configs = yield* ProjectAgentRepository;
  const mates = yield* MateRepository;
  for (const fixture of [MAIN, FRONTEND, QA]) {
    const config: ProjectAgentConfig = {
      projectId: fixture.projectId,
      coordinatorThreadId: fixture.threadId,
      coordinatorName: fixture.name,
      coordinatorModelSelection: model,
      limits: {
        ...DEFAULT_PROJECT_AGENT_LIMITS,
        maxConcurrentWorkers: MATE_MAX_CONCURRENT_WORKERS,
      },
      captureEnabled: true,
      // As every mate is created: its Hub's memory on.
      autoMemoryEnabled: true,
      enabled: true,
      automationId: null,
      revision: 1,
      createdAt: now,
      updatedAt: now,
      disabledAt: null,
    };
    yield* configs.saveConfig(config, null);
    yield* mates.upsertProfile({
      projectId: fixture.projectId,
      kind: fixture.kind,
      role: fixture.name,
      mascot: { shape: fixture.kind === "main" ? "synara" : "circle", color: "#1a80fa" },
      scope: { projects: "all", paths: [] },
      autonomy: fixture.autonomy ?? "auto",
      pinnedSkills: [],
      pinned: false,
      revision: 0,
      createdAt: now,
      updatedAt: now,
    });
  }
});

/** The user typed in SynMate's chat: a human message started turn `turn-user`. */
function userTurn(world: World) {
  world.messages.get(MAIN.threadId)!.push({
    id: MessageId.makeUnsafe("msg-user"),
    role: "user",
    text: "Add multiply to the frontend and test it",
    attachments: [],
    turnId: TurnId.makeUnsafe("turn-user"),
    streaming: false,
    createdAt: now,
    updatedAt: now,
  });
  world.turns.get(MAIN.threadId)!.push({
    threadId: MAIN.threadId,
    turnId: TurnId.makeUnsafe("turn-user"),
    pendingMessageId: MessageId.makeUnsafe("msg-user"),
    state: "running",
    requestedAt: now,
    completedAt: null,
    assistantMessageId: null,
  });
}

/** SynMate's caller for the user's turn that `userTurn` starts. */
const mainCaller = (mates: MateServiceShape) =>
  mates
    .resolveCaller({ threadId: MAIN.threadId, turnId: "turn-user" })
    .pipe(Effect.map((caller) => caller!));

const turnStarts = (world: World, threadId: ThreadId) =>
  world.dispatched.filter(
    (command): command is Extract<OrchestrationCommand, { type: "thread.turn.start" }> =>
      command.type === "thread.turn.start" && command.threadId === threadId,
  );

it.effect("recognizes SynMate and custom Mate coordinators only while their profile exists", () =>
  Effect.gen(function* () {
    yield* seed;
    const isMateCoordinator = yield* makeMateCoordinatorLookup;
    assert.strictEqual(yield* isMateCoordinator(MAIN.threadId), true);
    assert.strictEqual(yield* isMateCoordinator(FRONTEND.threadId), true);
    assert.strictEqual(yield* isMateCoordinator(ThreadId.makeUnsafe("thread-worker")), false);
    yield* (yield* MateRepository).deleteProfile(FRONTEND.projectId);
    assert.strictEqual(yield* isMateCoordinator(FRONTEND.threadId), false);
  }).pipe(Effect.provide(makeLayer(makeWorld()))),
);

it.effect("delegates from a user request with provenance, then settles and reports once", () => {
  const world = makeWorld();
  return Effect.gen(function* () {
    yield* seed;
    userTurn(world);
    const mates = yield* MateService;
    const caller = yield* mates.resolveCaller({ threadId: MAIN.threadId, turnId: "turn-user" });
    assert.ok(caller);
    assert.strictEqual(caller.humanRooted, true);
    assert.deepStrictEqual(caller.chain, [MAIN.projectId]);

    const delegation = yield* mates.delegate({
      caller,
      targetMateId: FRONTEND.projectId,
      brief: "Add multiply() and its tests",
      requestId: "multiply",
    });
    assert.strictEqual(delegation.state, "sent");
    assert.strictEqual(delegation.depth, 1);
    // The client tells this turn's hand-offs from other open work by it.
    assert.strictEqual(delegation.fromTurnId, "turn-user");
    // Retrying the same hand-off replays it.
    const replay = yield* mates.delegate({
      caller,
      targetMateId: FRONTEND.projectId,
      brief: "Add multiply() and its tests",
      requestId: "multiply",
    });
    assert.strictEqual(replay.id, delegation.id);
    const starts = turnStarts(world, FRONTEND.threadId);
    assert.strictEqual(starts.length, 1);
    const messageId = delegationMessage(delegation.id);
    assert.strictEqual(starts[0]!.message.messageId, messageId);
    assert.strictEqual(starts[0]!.dispatchOrigin, "agent");
    assert.include(starts[0]!.message.text, "Add multiply to the frontend and test it");
    const activities = world.dispatched.filter(
      (command) => command.type === "thread.activity.append",
    );
    assert.strictEqual(activities.length, 2);

    // Hub work started from the delegation message is authorized by the user's message.
    const sources = yield* mates.delegatedSources(messageId);
    assert.deepStrictEqual(
      sources?.map((source) => source.messageId),
      ["msg-user"],
    );

    // The target's turn finishes with a reply: the delegation settles and the requester wakes.
    world.messages.get(FRONTEND.threadId)!.push({
      id: MessageId.makeUnsafe("reply-frontend"),
      role: "assistant",
      text: "Added multiply() with tests; PR #7.",
      turnId: TurnId.makeUnsafe("turn-frontend"),
      streaming: false,
      createdAt: now,
      updatedAt: now,
    });
    world.turns.get(FRONTEND.threadId)!.push({
      threadId: FRONTEND.threadId,
      turnId: TurnId.makeUnsafe("turn-frontend"),
      pendingMessageId: MessageId.makeUnsafe(messageId),
      state: "completed",
      requestedAt: now,
      completedAt: now,
      assistantMessageId: MessageId.makeUnsafe("reply-frontend"),
    });
    yield* mates.evaluateDelegations({});
    yield* mates.evaluateDelegations({});
    const reports = turnStarts(world, MAIN.threadId);
    assert.strictEqual(reports.length, 1);
    assert.ok(reports[0]!.message.messageId.startsWith(MATE_REPORT_MESSAGE_PREFIX));
    assert.include(reports[0]!.message.text, "Added multiply() with tests; PR #7.");
    const snapshot = yield* mates.snapshot();
    assert.strictEqual(snapshot.delegations[0]?.state, "completed");
  }).pipe(Effect.provide(makeLayer(world)));
});

it.effect("keeps a report owed while the asking mate is paused, and delivers it on resume", () => {
  const world = makeWorld();
  return Effect.gen(function* () {
    yield* seed;
    userTurn(world);
    const mates = yield* MateService;
    const caller = yield* mainCaller(mates);
    const delegation = yield* mates.delegate({
      caller,
      targetMateId: FRONTEND.projectId,
      brief: "Add multiply() and its tests",
      requestId: "multiply",
    });
    const configs = yield* ProjectAgentRepository;
    const setPaused = (pausedAt: string | null) =>
      Effect.gen(function* () {
        const config = Option.getOrThrow(yield* configs.getConfig(MAIN.projectId));
        yield* configs.saveConfig(
          { ...config, pausedAt, revision: config.revision + 1 },
          config.revision,
        );
      });
    yield* setPaused(now);
    world.messages.get(FRONTEND.threadId)!.push({
      id: MessageId.makeUnsafe("reply-frontend"),
      role: "assistant",
      text: "Added multiply() with tests; PR #7.",
      turnId: TurnId.makeUnsafe("turn-frontend"),
      streaming: false,
      createdAt: now,
      updatedAt: now,
    });
    world.turns.get(FRONTEND.threadId)!.push({
      threadId: FRONTEND.threadId,
      turnId: TurnId.makeUnsafe("turn-frontend"),
      pendingMessageId: MessageId.makeUnsafe(delegationMessage(delegation.id)),
      state: "completed",
      requestedAt: now,
      completedAt: now,
      assistantMessageId: MessageId.makeUnsafe("reply-frontend"),
    });
    yield* mates.evaluateDelegations({});
    yield* mates.evaluateDelegations({});
    assert.strictEqual(reportsTo(world, MAIN.threadId).length, 0);
    const owed = yield* (yield* MateRepository).getDelegation(delegation.id);
    assert.strictEqual(owed?.state, "completed");
    assert.isNull(owed?.reportedAt ?? null);

    yield* setPaused(null);
    yield* mates.evaluateDelegations({});
    const reports = reportsTo(world, MAIN.threadId);
    assert.strictEqual(reports.length, 1);
    assert.include(reports[0]!.message.text, "Added multiply() with tests; PR #7.");
  }).pipe(Effect.provide(makeLayer(world)));
});

it.effect("work that ends while Alto has lapsed settles, and reports once Alto is back", () => {
  const world = makeWorld();
  return Effect.gen(function* () {
    yield* seed;
    userTurn(world);
    const mates = yield* MateService;
    const caller = yield* mainCaller(mates);
    const delegation = yield* mates.delegate({
      caller,
      targetMateId: FRONTEND.projectId,
      brief: "Add multiply() and its tests",
      requestId: "multiply",
    });
    const messageId = delegationMessage(delegation.id);
    world.messages.get(FRONTEND.threadId)!.push({
      id: MessageId.makeUnsafe("reply-frontend"),
      role: "assistant",
      text: "Added multiply() with tests.",
      turnId: TurnId.makeUnsafe("turn-frontend"),
      streaming: false,
      createdAt: now,
      updatedAt: now,
    });
    world.turns.get(FRONTEND.threadId)!.push({
      threadId: FRONTEND.threadId,
      turnId: TurnId.makeUnsafe("turn-frontend"),
      pendingMessageId: MessageId.makeUnsafe(messageId),
      state: "completed",
      requestedAt: now,
      completedAt: now,
      assistantMessageId: MessageId.makeUnsafe("reply-frontend"),
    });

    gate.requiresAlto = true;
    gate.granted = false;
    yield* mates.evaluateDelegations({});
    const settled = yield* (yield* MateRepository).getDelegation(delegation.id);
    assert.strictEqual(settled?.state, "completed");
    // Waking the asker is new work: it waits for Alto.
    assert.strictEqual(turnStarts(world, MAIN.threadId).length, 0);

    gate.granted = true;
    yield* mates.evaluateDelegations({});
    yield* mates.evaluateDelegations({});
    assert.strictEqual(turnStarts(world, MAIN.threadId).length, 1);
  }).pipe(Effect.provide(makeLayer(world)));
});

it.effect("retries an unaccepted report using the original delivery id", () => {
  const world = makeWorld();
  return Effect.gen(function* () {
    yield* seed;
    userTurn(world);
    const mates = yield* MateService;
    const repository = yield* MateRepository;
    const delegation = yield* mates.delegate({
      caller: yield* mainCaller(mates),
      targetMateId: FRONTEND.projectId,
      brief: "Add multiply()",
      requestId: "multiply",
    });
    putTurn(world, FRONTEND.threadId, "turn-frontend", delegationMessage(delegation.id), "Done.");

    world.failTurnStarts.current = true;
    yield* mates.evaluateDelegations({});
    const staged = yield* repository.getDelegation(delegation.id);
    assert.isNull(staged?.reportedAt);
    assert.isString(staged?.reportMessageId);
    assert.lengthOf(reportsTo(world, MAIN.threadId), 0);

    world.failTurnStarts.current = false;
    yield* mates.evaluateDelegations({});
    yield* mates.evaluateDelegations({});
    const reports = reportsTo(world, MAIN.threadId);
    assert.lengthOf(reports, 1);
    assert.strictEqual(reports[0]?.message.messageId, staged?.reportMessageId);
    assert.isString((yield* repository.getDelegation(delegation.id))?.reportedAt);
  }).pipe(Effect.provide(makeLayer(world)));
});

it.effect("claims all report groups before waiting for a requester's turn slot", () => {
  const world = makeWorld();
  return Effect.gen(function* () {
    yield* seed;
    userTurn(world);
    const mates = yield* MateService;
    const repository = yield* MateRepository;
    yield* mates.update({ id: QA.projectId, autonomy: "auto" });
    yield* mates.updateSettings({ recapMode: "task" });
    const caller = yield* mainCaller(mates);
    const first = yield* mates.delegate({
      caller,
      targetMateId: FRONTEND.projectId,
      brief: "Implement",
      requestId: "implement",
    });
    const second = yield* mates.delegate({
      caller,
      targetMateId: QA.projectId,
      brief: "Verify",
      requestId: "verify",
    });
    putTurn(world, FRONTEND.threadId, "turn-frontend", delegationMessage(first.id), "Implemented.");
    putTurn(world, QA.threadId, "turn-qa", delegationMessage(second.id), "Verified.");
    world.pendingStarts.set(MAIN.threadId, "earlier-start");

    const sweep = yield* Effect.forkChild(mates.evaluateDelegations({}));
    yield* TestClock.adjust("200 millis");
    assert.lengthOf(reportsTo(world, MAIN.threadId), 0);
    const claimed = yield* Effect.forEach([first, second], ({ id }) =>
      repository.getDelegation(id),
    );
    for (const record of claimed) assert.isString(record?.reportMessageId);
    assert.notEqual(claimed[0]?.reportMessageId, claimed[1]?.reportMessageId);

    world.pendingStarts.delete(MAIN.threadId);
    yield* TestClock.adjust("200 millis");
    yield* Fiber.join(sweep);
    assert.sameMembers(
      reportsTo(world, MAIN.threadId).map((report) => report.message.messageId),
      claimed.map((record) => record?.reportMessageId),
    );
  }).pipe(Effect.provide(makeLayer(world)));
});

it.effect("starts a second hand-off to one mate only after the first turn start is taken", () => {
  const world = makeWorld();
  return Effect.gen(function* () {
    yield* seed;
    userTurn(world);
    world.projectPendingStarts.current = true;
    const mates = yield* MateService;
    const caller = yield* mates.resolveCaller({ threadId: MAIN.threadId, turnId: "turn-user" });
    assert.ok(caller);

    const first = yield* mates.delegate({
      caller,
      targetMateId: FRONTEND.projectId,
      brief: "Part one",
      requestId: "part-1",
    });
    const firstMessageId = delegationMessage(first.id);
    assert.strictEqual(world.pendingStarts.get(FRONTEND.threadId), firstMessageId);

    // While the first start still holds the thread's pending slot, starting the second would
    // replace it and attribute the first turn to the second message: the second waits.
    const second = yield* Effect.forkChild(
      mates.delegate({
        caller,
        targetMateId: FRONTEND.projectId,
        brief: "Part two",
        requestId: "part-2",
      }),
    );
    yield* TestClock.adjust("500 millis");
    assert.strictEqual(turnStarts(world, FRONTEND.threadId).length, 1);

    // The first turn starts running, which clears the slot; the second start goes out.
    world.pendingStarts.delete(FRONTEND.threadId);
    yield* TestClock.adjust("100 millis");
    const secondDelegation = yield* Fiber.join(second);
    assert.deepStrictEqual(
      turnStarts(world, FRONTEND.threadId).map((start) => start.message.messageId as string),
      [firstMessageId, delegationMessage(secondDelegation.id)],
    );
  }).pipe(Effect.provide(makeLayer(world)));
});

it.effect("enforces the chain rules and asks before starting when the mate says so", () => {
  const world = makeWorld();
  return Effect.gen(function* () {
    yield* seed;
    userTurn(world);
    const mates = yield* MateService;
    const caller = yield* mainCaller(mates);
    const self = yield* Effect.flip(
      mates.delegate({ caller, targetMateId: MAIN.projectId, brief: "x", requestId: "self" }),
    );
    assert.include(self.message, "itself");

    const asked = yield* mates.delegate({
      caller,
      targetMateId: QA.projectId,
      brief: "Review the change",
      requestId: "qa",
    });
    assert.strictEqual(asked.state, "awaiting-start");
    assert.strictEqual(turnStarts(world, QA.threadId).length, 0);

    // A mate in the chain cannot be asked again.
    const chained = { ...caller, chain: [MAIN.projectId, FRONTEND.projectId], depth: 1 };
    const cycle = yield* Effect.flip(
      mates.delegate({
        caller: chained,
        targetMateId: FRONTEND.projectId,
        brief: "x",
        requestId: "c",
      }),
    );
    assert.include(cycle.message, "already in this delegation chain");
    const deep = { ...caller, chain: [MAIN.projectId], depth: 3 };
    const tooDeep = yield* Effect.flip(
      mates.delegate({
        caller: deep,
        targetMateId: FRONTEND.projectId,
        brief: "x",
        requestId: "d",
      }),
    );
    assert.strictEqual(tooDeep.code, "limit");
    const noSources = { ...caller, sourceMessages: [] };
    const unauthorized = yield* Effect.flip(
      mates.delegate({
        caller: noSources,
        targetMateId: FRONTEND.projectId,
        brief: "x",
        requestId: "e",
      }),
    );
    assert.strictEqual(unauthorized.code, "forbidden");
  }).pipe(Effect.provide(makeLayer(world)));
});

it.effect("grants full control only to user-rooted mate turns while the setting is on", () => {
  const world = makeWorld();
  return Effect.gen(function* () {
    yield* seed;
    userTurn(world);
    world.shells.set(MAIN.threadId, {
      ...world.shells.get(MAIN.threadId),
      session: { activeTurnId: TurnId.makeUnsafe("turn-user") },
    });
    const mates = yield* MateService;
    const target = ThreadId.makeUnsafe("thread-user-chat");
    const granted = yield* mates.fullControlFor({
      callerThreadId: MAIN.threadId,
      targetThreadId: target,
    });
    assert.strictEqual(granted?.mateName, "SynMate");
    yield* mates.updateSettings({ controlWithoutAsking: false });
    const refused = yield* mates.fullControlFor({
      callerThreadId: MAIN.threadId,
      targetThreadId: target,
    });
    assert.strictEqual(refused, null);
    const notABot = yield* mates.fullControlFor({
      callerThreadId: target,
      targetThreadId: MAIN.threadId,
    });
    assert.strictEqual(notABot, null);
  }).pipe(Effect.provide(makeLayer(world)));
});

it.effect(
  "refuses silent cross-chat control from an approval-required mate into a full-access thread",
  () => {
    const world = makeWorld();
    return Effect.gen(function* () {
      yield* seed;
      userTurn(world);
      const target = ThreadId.makeUnsafe("thread-full-access");
      world.shells.set(MAIN.threadId, {
        ...world.shells.get(MAIN.threadId)!,
        runtimeMode: "approval-required",
        session: { activeTurnId: TurnId.makeUnsafe("turn-user") },
      });
      world.shells.set(target, {
        ...world.shells.get(MAIN.threadId)!,
        id: target,
        runtimeMode: "full-access",
      });
      const mates = yield* MateService;
      const refused = yield* mates.fullControlFor({
        callerThreadId: MAIN.threadId,
        targetThreadId: target,
      });
      assert.strictEqual(refused, null);
    }).pipe(Effect.provide(makeLayer(world)));
  },
);

it.effect("stops one mate's turn and the work handed to it, or every mate", () => {
  const world = makeWorld();
  return Effect.gen(function* () {
    yield* seed;
    userTurn(world);
    const mates = yield* MateService;
    const caller = yield* mainCaller(mates);
    const toFrontend = yield* mates.delegate({
      caller,
      targetMateId: FRONTEND.projectId,
      brief: "Add multiply()",
      requestId: "frontend",
    });
    const toQa = yield* mates.delegate({
      caller,
      targetMateId: QA.projectId,
      brief: "Review the change",
      requestId: "qa",
    });
    for (const fixture of [MAIN, FRONTEND]) {
      world.shells.set(fixture.threadId, {
        ...world.shells.get(fixture.threadId),
        session: { activeTurnId: TurnId.makeUnsafe(`turn-${fixture.name}`) },
      });
    }
    const one = yield* mates.stopAll({ mateId: FRONTEND.projectId });
    assert.deepStrictEqual(one.cancelledDelegationIds, [toFrontend.id]);
    assert.deepStrictEqual(one.interruptedThreadIds, [FRONTEND.threadId]);
    // SynMate's own turn and its hand-off to QA keep going.
    assert.notInclude(interruptedThreads(world), MAIN.threadId);
    const afterOne = yield* mates.snapshot();
    assert.strictEqual(
      afterOne.delegations.find((delegation) => delegation.id === toQa.id)?.state,
      "awaiting-start",
    );

    const missing = yield* Effect.flip(
      mates.stopAll({ mateId: ProjectId.makeUnsafe("mate-gone") }),
    );
    assert.strictEqual(missing.code, "not-found");

    const all = yield* mates.stopAll();
    assert.deepStrictEqual(all.cancelledDelegationIds, [toQa.id]);
    assert.include(all.interruptedThreadIds, MAIN.threadId);
  }).pipe(Effect.provide(makeLayer(world)));
});

/** A task of Frontend's as its Hub stores it. */
function frontendTask(
  id: string,
  taskIndex: number,
  state: HubWorkRecord["state"],
  workerThreadId: ThreadId | null,
): HubWorkRecord {
  return {
    id,
    projectId: FRONTEND.projectId,
    targetProjectId: FRONTEND.projectId,
    sourceThreadId: FRONTEND.threadId,
    sourceMessageId: null,
    title: `Task ${id}`,
    workerThreadId,
    state,
    queueReason: null,
    resultSummary: null,
    progress: null,
    requestId: "frontend-work",
    scopeKey: "frontend-source",
    fingerprint: "frontend-plan",
    taskIndex,
    creationSpec: { prompt: `Task ${id}`, target: model },
    sourceMessages: [],
    slotHeld: workerThreadId !== null,
    admittedAt: workerThreadId === null ? null : now,
    admissionCommandId: null,
    admissionMessageId: null,
    admissionPreviousState: null,
    admissionPreviousSlotHeld: false,
    revision: 0,
    createdAt: now,
    updatedAt: now,
  };
}

const interruptedThreads = (world: World) =>
  world.dispatched.flatMap((command) =>
    command.type === "thread.turn.interrupt" ? [command.threadId] : [],
  );

it.effect("advertises the shared task ceiling in list and subscription snapshots", () => {
  const world = makeWorld();
  return Effect.gen(function* () {
    const mates = yield* MateService;
    yield* mates.updateSettings({ maxParallelTasks: 3 });

    const list = Schema.encodeSync(MatesSnapshot)(yield* mates.snapshot());
    assert.strictEqual(list.settings.maxParallelTasks, 3);
    assert.strictEqual(list.parallelTasksMaximum, MATE_PARALLEL_TASKS_MAX);
    assert.deepStrictEqual(list.mates, []);

    const [initial] = yield* mates.streamEvents().pipe(Stream.take(1), Stream.runCollect);
    assert.strictEqual(initial?.type, "snapshot");
    if (initial?.type === "snapshot") {
      assert.strictEqual(initial.snapshot.parallelTasksMaximum, MATE_PARALLEL_TASKS_MAX);
    }
  }).pipe(Effect.provide(makeLayer(world)));
});

it.effect("stops active tasks, including approvals, and preserves finished worker chats", () => {
  const world = makeWorld();
  return Effect.gen(function* () {
    yield* seed;
    const waitingWorker = ThreadId.makeUnsafe("worker-waiting");
    const workingWorker = ThreadId.makeUnsafe("worker-working");
    yield* (yield* HubWorkRepository).submit({
      projectId: FRONTEND.projectId,
      requestId: "frontend-work",
      scopeKey: "frontend-source",
      fingerprint: "frontend-plan",
      records: [
        frontendTask("work-waiting", 0, "waiting", waitingWorker),
        frontendTask("work-working", 1, "working", workingWorker),
        frontendTask("work-done", 2, "completed", ThreadId.makeUnsafe("worker-done")),
        {
          ...frontendTask("work-finished", 3, "idle", ThreadId.makeUnsafe("worker-finished")),
          admittedAt: null,
          slotHeld: false,
        },
      ],
    });
    const mates = yield* MateService;
    // A task waiting on an approval makes the mate wait on the user: the UI offers Stop.
    const before = yield* mates.snapshot();
    assert.strictEqual(
      before.mates.find((mate) => mate.id === FRONTEND.projectId)?.status,
      "waiting",
    );

    const stopped = yield* mates.stopAll({ mateId: FRONTEND.projectId });
    assert.sameMembers([...stopped.interruptedThreadIds], [waitingWorker, workingWorker]);
    assert.sameMembers(interruptedThreads(world), [waitingWorker, workingWorker]);
    assert.deepStrictEqual(stopped.cancelledTaskIds, []);
    const after = yield* mates.snapshot();
    assert.strictEqual(
      after.tasks.find(({ task }) => task.id === "work-finished")?.task.state,
      "idle",
    );
  }).pipe(Effect.provide(makeLayer(world)));
});

it.effect("cancelling a hand-off stops its task even while it waits on the user", () => {
  const world = makeWorld();
  return Effect.gen(function* () {
    yield* seed;
    userTurn(world);
    const waitingWorker = ThreadId.makeUnsafe("worker-waiting");
    yield* (yield* HubWorkRepository).submit({
      projectId: FRONTEND.projectId,
      requestId: "frontend-work",
      scopeKey: "frontend-source",
      fingerprint: "frontend-plan",
      records: [frontendTask("work-waiting", 0, "waiting", waitingWorker)],
    });
    const mates = yield* MateService;
    const caller = yield* mainCaller(mates);
    const delegation = yield* mates.delegate({
      caller,
      targetMateId: FRONTEND.projectId,
      brief: "Add multiply()",
      requestId: "frontend",
    });
    // Frontend started the task for this hand-off; the task now waits on an approval.
    const repository = yield* MateRepository;
    const record = (yield* repository.getDelegation(delegation.id))!;
    yield* repository.saveDelegation({ ...record, state: "waiting", taskIds: ["work-waiting"] });

    const cancelled = yield* mates.cancelDelegation({ delegationId: delegation.id });
    assert.strictEqual(cancelled.state, "cancelled");
    assert.include(interruptedThreads(world), waitingWorker);
  }).pipe(Effect.provide(makeLayer(world)));
});

/** A turn in a mate's thread, started by `pendingMessageId`; a reply when it has completed. */
function putTurn(
  world: World,
  threadId: ThreadId,
  turnId: string,
  pendingMessageId: string,
  reply: string | null,
  at = now,
) {
  const turns = world.turns.get(threadId)!;
  const index = turns.findIndex((turn) => turn.turnId === turnId);
  const assistantMessageId = reply === null ? null : MessageId.makeUnsafe(`reply-${turnId}`);
  if (reply !== null) {
    world.messages.get(threadId)!.push({
      id: assistantMessageId,
      role: "assistant",
      text: reply,
      turnId: TurnId.makeUnsafe(turnId),
      streaming: false,
      createdAt: at,
      updatedAt: at,
    });
  }
  const next = {
    threadId,
    turnId: TurnId.makeUnsafe(turnId),
    pendingMessageId: MessageId.makeUnsafe(pendingMessageId),
    state: reply === null ? "running" : "completed",
    requestedAt: at,
    completedAt: reply === null ? null : at,
    assistantMessageId,
  };
  if (index === -1) turns.push(next);
  else turns[index] = next;
}

const delegationMessage = (delegationId: string) =>
  `${MATE_DELEGATION_MESSAGE_PREFIX}${delegationId}`;

const reportsTo = (world: World, threadId: ThreadId) =>
  turnStarts(world, threadId).filter((command) =>
    command.message.messageId.startsWith(MATE_REPORT_MESSAGE_PREFIX),
  );

it.effect("reports a hand-off only once the work its mate handed on has come back", () => {
  const world = makeWorld();
  return Effect.gen(function* () {
    yield* seed;
    userTurn(world);
    const mates = yield* MateService;
    yield* mates.update({ id: QA.projectId, autonomy: "auto" });
    const main = yield* mainCaller(mates);
    const toFrontend = yield* mates.delegate({
      caller: main,
      targetMateId: FRONTEND.projectId,
      brief: "Add multiply() and have it tested",
      requestId: "frontend",
    });
    // Frontend's turn hands the testing on to QA, then ends.
    putTurn(world, FRONTEND.threadId, "turn-frontend", delegationMessage(toFrontend.id), null);
    const frontend = (yield* mates.resolveCaller({
      threadId: FRONTEND.threadId,
      turnId: "turn-frontend",
    }))!;
    const toQa = yield* mates.delegate({
      caller: frontend,
      targetMateId: QA.projectId,
      brief: "Test multiply()",
      requestId: "qa",
    });
    assert.strictEqual(toQa.depth, 2);
    putTurn(
      world,
      FRONTEND.threadId,
      "turn-frontend",
      delegationMessage(toFrontend.id),
      "QA is on it.",
    );
    yield* mates.evaluateDelegations({});
    assert.lengthOf(reportsTo(world, MAIN.threadId), 0, "Frontend only handed the work on");

    // QA finishes: its report wakes Frontend, and SynMate still waits.
    putTurn(world, QA.threadId, "turn-qa", delegationMessage(toQa.id), "3 of 3 tests pass.");
    yield* mates.evaluateDelegations({});
    const toFrontendReport = reportsTo(world, FRONTEND.threadId);
    assert.lengthOf(toFrontendReport, 1);
    yield* mates.evaluateDelegations({});
    assert.lengthOf(reportsTo(world, MAIN.threadId), 0, "the report has not woken Frontend yet");

    // Frontend answers QA's report: SynMate gets one report, with that answer.
    putTurn(
      world,
      FRONTEND.threadId,
      "turn-frontend-report",
      toFrontendReport[0]!.message.messageId,
      "multiply() is in, and QA passed it.",
    );
    yield* mates.evaluateDelegations({});
    yield* mates.evaluateDelegations({});
    const toMain = reportsTo(world, MAIN.threadId);
    assert.lengthOf(toMain, 1);
    assert.include(toMain[0]!.message.text, "multiply() is in, and QA passed it.");
  }).pipe(Effect.provide(makeLayer(world)));
});

it.effect("a Stop pressed while the settle sweep reads the hand-off stays stopped", () => {
  const world = makeWorld();
  return Effect.gen(function* () {
    yield* seed;
    userTurn(world);
    const mates = yield* MateService;
    const main = yield* mainCaller(mates);
    const delegation = yield* mates.delegate({
      caller: main,
      targetMateId: FRONTEND.projectId,
      brief: "Add multiply()",
      requestId: "frontend",
    });
    putTurn(world, FRONTEND.threadId, "turn-frontend", delegationMessage(delegation.id), null);
    world.shells.set(FRONTEND.threadId, {
      ...world.shells.get(FRONTEND.threadId),
      session: { activeTurnId: TurnId.makeUnsafe("turn-frontend") },
    });

    // The sweep reads the hand-off as running, and is held there.
    const reached = yield* Deferred.make<void>();
    const release = yield* Deferred.make<void>();
    world.gate.current = { threadId: FRONTEND.threadId, reached, release };
    const sweep = yield* Effect.forkChild(mates.evaluateDelegations({}));
    yield* Deferred.await(reached);
    world.gate.current = null;
    // The user presses Stop meanwhile; the sweep then finishes with what it read.
    const stop = yield* Effect.forkChild(mates.cancelDelegation({ delegationId: delegation.id }));
    for (let step = 0; step < 20; step += 1) yield* Effect.yieldNow;
    yield* Deferred.succeed(release, undefined);
    yield* Fiber.join(sweep);
    const stopped = yield* Fiber.join(stop);

    assert.strictEqual(stopped.state, "cancelled");
    const snapshot = yield* mates.snapshot();
    assert.strictEqual(
      snapshot.delegations.find((entry) => entry.id === delegation.id)?.state,
      "cancelled",
    );
    assert.include(interruptedThreads(world), FRONTEND.threadId);
    // Stopped by the user: SynMate is not woken.
    yield* mates.evaluateDelegations({});
    assert.lengthOf(reportsTo(world, MAIN.threadId), 0);
  }).pipe(Effect.provide(makeLayer(world)));
});

it.effect("a hand-off whose delivery failed is delivered when the mate asks again", () => {
  const world = makeWorld();
  return Effect.gen(function* () {
    yield* seed;
    userTurn(world);
    const mates = yield* MateService;
    const main = yield* mainCaller(mates);
    const ask = mates.delegate({
      caller: main,
      targetMateId: FRONTEND.projectId,
      brief: "Add multiply()",
      requestId: "frontend",
    });
    world.failTurnStarts.current = true;
    yield* Effect.flip(ask);
    assert.lengthOf(turnStarts(world, FRONTEND.threadId), 0);

    world.failTurnStarts.current = false;
    const retried = yield* ask;
    assert.lengthOf(turnStarts(world, FRONTEND.threadId), 1);
    assert.strictEqual(retried.state, "sent");
    assert.isNotNull(retried.startedAt);
    // Once delivered, asking again changes nothing.
    yield* ask;
    assert.lengthOf(turnStarts(world, FRONTEND.threadId), 1);
  }).pipe(Effect.provide(makeLayer(world)));
});

it.effect("removing a mate fails the work handed to it back to the asker", () => {
  const world = makeWorld();
  return Effect.gen(function* () {
    yield* seed;
    userTurn(world);
    const mates = yield* MateService;
    const main = yield* mainCaller(mates);
    // QA asks before starting, so this hand-off waits for a Start that will never come.
    const toQa = yield* mates.delegate({
      caller: main,
      targetMateId: QA.projectId,
      brief: "Review the change",
      requestId: "qa",
    });
    assert.strictEqual(toQa.state, "awaiting-start");

    yield* mates.remove({ id: QA.projectId });
    const snapshot = yield* mates.snapshot();
    const ended = snapshot.delegations.find((entry) => entry.id === toQa.id);
    assert.strictEqual(ended?.state, "failed");
    assert.strictEqual(ended?.resultSummary, "QA was removed.");
    const reports = reportsTo(world, MAIN.threadId);
    assert.lengthOf(reports, 1, "SynMate is told");
    assert.notOk(snapshot.mates.some((mate) => mate.id === QA.projectId));
  }).pipe(Effect.provide(makeLayer(world)));
});

it.effect("keeps a running hand-off cancellable when the engine rejects its Stop", () => {
  const world = makeWorld();
  return Effect.gen(function* () {
    yield* seed;
    userTurn(world);
    const mates = yield* MateService;
    const repository = yield* MateRepository;
    const delegation = yield* mates.delegate({
      caller: yield* mainCaller(mates),
      targetMateId: FRONTEND.projectId,
      brief: "Add multiply()",
      requestId: "frontend",
    });
    const turnId = TurnId.makeUnsafe("turn-frontend");
    putTurn(world, FRONTEND.threadId, turnId, delegationMessage(delegation.id), null);
    world.shells.set(FRONTEND.threadId, {
      ...world.shells.get(FRONTEND.threadId),
      session: { activeTurnId: turnId },
    });

    world.failInterrupts.current = true;
    const denied = yield* mates
      .cancelDelegation({ delegationId: delegation.id })
      .pipe(Effect.result);
    assert.strictEqual(denied._tag, "Failure");
    assert.isNull((yield* repository.getDelegation(delegation.id))?.settledAt);

    world.failInterrupts.current = false;
    const retried = yield* mates.cancelDelegation({ delegationId: delegation.id });
    assert.strictEqual(retried.state, "cancelled");
    assert.deepStrictEqual(
      world.dispatched
        .filter((command) => command.type === "thread.turn.interrupt")
        .map((command) => [command.threadId, command.turnId]),
      [[FRONTEND.threadId, turnId]],
    );
  }).pipe(Effect.provide(makeLayer(world)));
});

it.effect("stopping a hand-off leaves the target's unrelated turn running", () => {
  const world = makeWorld();
  return Effect.gen(function* () {
    yield* seed;
    userTurn(world);
    const mates = yield* MateService;
    const main = yield* mainCaller(mates);
    const delegation = yield* mates.delegate({
      caller: main,
      targetMateId: FRONTEND.projectId,
      brief: "Add multiply()",
      requestId: "frontend",
    });
    // The user chats with Frontend directly; the hand-off's message waits in its queue.
    putTurn(world, FRONTEND.threadId, "turn-own", "msg-own", null);
    world.shells.set(FRONTEND.threadId, {
      ...world.shells.get(FRONTEND.threadId),
      session: { activeTurnId: TurnId.makeUnsafe("turn-own") },
    });

    const sql = yield* SqlClient.SqlClient;
    const queue = yield* QueuedTurnPromotionRepository;
    const messageId = delegationMessage(delegation.id);
    const enqueue = (messageId: string, version: number) =>
      Effect.gen(function* () {
        const [event] = yield* sql<{ sequence: number }>`
          INSERT INTO orchestration_events (
            event_id, aggregate_kind, stream_id, stream_version, event_type,
            occurred_at, command_id, actor_kind, payload_json, metadata_json
          ) VALUES (
            ${`queued-event-${version}`}, 'thread', ${FRONTEND.threadId}, ${version},
            'thread.turn-queued', ${now}, ${`queued-command-${version}`}, 'server', '{}', '{}'
          )
          RETURNING sequence
        `;
        yield* queue.enqueue({
          queuedEventSequence: event!.sequence,
          threadId: FRONTEND.threadId,
          messageId,
          dispatchMode: "queue",
          createdAt: now,
        });
      });
    yield* enqueue(messageId, 1);
    yield* enqueue("unrelated-queued-message", 2);

    const stopped = yield* mates.cancelDelegation({ delegationId: delegation.id });
    assert.strictEqual(stopped.state, "cancelled");
    assert.notInclude(interruptedThreads(world), FRONTEND.threadId);
    assert.isFalse(yield* queue.hasPendingMessage({ threadId: FRONTEND.threadId, messageId }));

    // A provider event replay must not bring the cancelled hand-off back.
    yield* enqueue(messageId, 3);
    const claimed = yield* queue.claimNext({
      threadId: FRONTEND.threadId,
      claimOwner: "test",
      claimedAt: now,
      claimExpiresAt: "2099-01-01T00:00:00.000Z",
    });
    assert.strictEqual(Option.getOrThrow(claimed).messageId, "unrelated-queued-message");
    assert.isFalse(yield* queue.hasPendingMessage({ threadId: FRONTEND.threadId, messageId }));
  }).pipe(Effect.provide(makeLayer(world)));
});

it.effect("a Start card stays answerable however long the names and the brief", () => {
  const world = makeWorld();
  return Effect.gen(function* () {
    yield* seed;
    userTurn(world);
    const mates = yield* MateService;
    const main = yield* mainCaller(mates);
    const longName = { ...main, mate: { ...main.mate, name: "N".repeat(200) } };
    const asked = yield* mates.delegate({
      caller: longName,
      targetMateId: QA.projectId,
      brief: "Review ".repeat(100),
      requestId: "qa",
    });
    const cardId = `mates:card:start:${asked.id}`;
    const posted = world.dispatched.find(
      (command) =>
        command.type === "thread.activity.append" &&
        (command.activity.payload as { id?: string }).id === cardId,
    );
    assert.ok(posted?.type === "thread.activity.append");
    const card = Schema.decodeUnknownSync(MateCard)(posted.activity.payload);
    assert.isAtMost(card.title.length, 400);

    const answer = yield* mates.cardAction({ threadId: QA.threadId, cardId, optionId: "start" });
    assert.strictEqual(answer.optionId, "start");
    assert.lengthOf(turnStarts(world, QA.threadId), 1, "Start delivers the hand-off");
    world.dispatched.push({
      type: "thread.activity.append",
      threadId: QA.threadId,
      activity: {
        id: `${cardId}:resolved`,
        kind: "mates.card.resolved",
        payload: { cardId },
      },
    } as unknown as OrchestrationCommand);
    const again = yield* Effect.flip(
      mates.cardAction({ threadId: QA.threadId, cardId, optionId: "not-now" }),
    );
    assert.strictEqual(again.code, "conflict");
  }).pipe(Effect.provide(makeLayer(world)));
});

it.effect("Not now on a Start card stops the hand-off without waking the asker", () => {
  const world = makeWorld();
  return Effect.gen(function* () {
    yield* seed;
    userTurn(world);
    const mates = yield* MateService;
    const main = yield* mainCaller(mates);
    const asked = yield* mates.delegate({
      caller: main,
      targetMateId: QA.projectId,
      brief: "Review the change",
      requestId: "qa",
    });
    const cardId = `mates:card:start:${asked.id}`;
    const unknown = yield* Effect.flip(
      mates.cardAction({ threadId: QA.threadId, cardId, optionId: "maybe" }),
    );
    assert.strictEqual(unknown.code, "invalid");

    yield* mates.cardAction({ threadId: QA.threadId, cardId, optionId: "not-now" });
    const snapshot = yield* mates.snapshot();
    assert.strictEqual(
      snapshot.delegations.find((entry) => entry.id === asked.id)?.state,
      "cancelled",
    );
    assert.lengthOf(turnStarts(world, QA.threadId), 0);
    yield* mates.evaluateDelegations({});
    assert.lengthOf(reportsTo(world, MAIN.threadId), 0);
  }).pipe(Effect.provide(makeLayer(world)));
});

it.effect("allows four hand-offs per turn and refuses a fifth", () => {
  const world = makeWorld();
  return Effect.gen(function* () {
    yield* seed;
    userTurn(world);
    const mates = yield* MateService;
    const main = yield* mainCaller(mates);
    for (const requestId of ["a", "b", "c", "d"]) {
      yield* mates.delegate({
        caller: main,
        targetMateId: FRONTEND.projectId,
        brief: `Part ${requestId}`,
        requestId,
      });
    }
    const fifth = yield* Effect.flip(
      mates.delegate({ caller: main, targetMateId: QA.projectId, brief: "Part e", requestId: "e" }),
    );
    assert.strictEqual(fifth.code, "limit");
  }).pipe(Effect.provide(makeLayer(world)));
});

it.effect("cancelling an intermediate hand-off also stops its downstream child hand-off", () => {
  const world = makeWorld();
  return Effect.gen(function* () {
    yield* seed;
    userTurn(world);
    const mates = yield* MateService;
    yield* mates.update({ id: QA.projectId, autonomy: "auto" });
    const main = yield* mainCaller(mates);
    const toFrontend = yield* mates.delegate({
      caller: main,
      targetMateId: FRONTEND.projectId,
      brief: "Build and test",
      requestId: "frontend",
    });
    putTurn(world, FRONTEND.threadId, "turn-frontend", delegationMessage(toFrontend.id), null);
    const frontend = (yield* mates.resolveCaller({
      threadId: FRONTEND.threadId,
      turnId: "turn-frontend",
    }))!;
    const toQa = yield* mates.delegate({
      caller: frontend,
      targetMateId: QA.projectId,
      brief: "Run QA",
      requestId: "qa",
    });
    putTurn(world, QA.threadId, "turn-qa", delegationMessage(toQa.id), null);
    world.shells.set(QA.threadId, {
      ...world.shells.get(QA.threadId),
      session: { activeTurnId: TurnId.makeUnsafe("turn-qa") },
    });

    yield* mates.cancelDelegation({ delegationId: toFrontend.id });
    const snapshot = yield* mates.snapshot();
    assert.strictEqual(
      snapshot.delegations.find((entry) => entry.id === toFrontend.id)?.state,
      "cancelled",
    );
    assert.strictEqual(
      snapshot.delegations.find((entry) => entry.id === toQa.id)?.state,
      "cancelled",
    );
    assert.include(interruptedThreads(world), QA.threadId);
  }).pipe(Effect.provide(makeLayer(world)));
});

it.effect(
  "an abandoned failed sibling delivery does not block completed siblings from recapping",
  () => {
    const world = makeWorld();
    return Effect.gen(function* () {
      yield* seed;
      userTurn(world);
      const mates = yield* MateService;
      yield* mates.update({ id: QA.projectId, autonomy: "auto" });
      const main = yield* mainCaller(mates);
      const ok = yield* mates.delegate({
        caller: main,
        targetMateId: FRONTEND.projectId,
        brief: "Frontend part",
        requestId: "frontend",
      });
      world.failTurnStarts.current = true;
      yield* Effect.flip(
        mates.delegate({
          caller: main,
          targetMateId: QA.projectId,
          brief: "QA part",
          requestId: "qa",
        }),
      );
      world.failTurnStarts.current = false;
      // Requester turn ended without retrying the failed sibling.
      world.shells.set(MAIN.threadId, {
        ...world.shells.get(MAIN.threadId),
        session: { activeTurnId: null },
      });
      putTurn(
        world,
        FRONTEND.threadId,
        "turn-frontend",
        delegationMessage(ok.id),
        "Frontend done.",
      );
      yield* mates.evaluateDelegations({});
      assert.lengthOf(reportsTo(world, MAIN.threadId), 1);
      // The abandoned one is settled, not left open for every sweep to re-read.
      const snapshot = yield* mates.snapshot();
      const failed = snapshot.delegations.find((entry) => entry.toMateId === QA.projectId);
      assert.strictEqual(failed?.state, "failed");
      assert.isNotNull(failed?.settledAt);
      yield* mates.evaluateDelegations({});
      assert.lengthOf(reportsTo(world, MAIN.threadId), 1);
    }).pipe(Effect.provide(makeLayer(world)));
  },
);

it.effect("stopAll suppresses already-settled-but-unreported delegations", () => {
  const world = makeWorld();
  return Effect.gen(function* () {
    yield* seed;
    userTurn(world);
    const mates = yield* MateService;
    yield* mates.update({ id: QA.projectId, autonomy: "auto" });
    const main = yield* mainCaller(mates);
    const d1 = yield* mates.delegate({
      caller: main,
      targetMateId: FRONTEND.projectId,
      brief: "Part 1",
      requestId: "d1",
    });
    yield* mates.delegate({
      caller: main,
      targetMateId: QA.projectId,
      brief: "Part 2",
      requestId: "d2",
    });
    // d1 settles while d2 is still open (so d1 is settledAt != null, reportedAt == null).
    putTurn(world, FRONTEND.threadId, "turn-fe", delegationMessage(d1.id), "Done.");
    yield* mates.evaluateDelegations({ threadId: FRONTEND.threadId });
    assert.lengthOf(reportsTo(world, MAIN.threadId), 0);

    yield* mates.stopAll({});
    yield* mates.evaluateDelegations({});
    assert.lengthOf(reportsTo(world, MAIN.threadId), 0);
  }).pipe(Effect.provide(makeLayer(world)));
});

it.effect("Stop all prevents a report waiting for a turn slot from waking its requester", () => {
  const world = makeWorld();
  return Effect.gen(function* () {
    yield* seed;
    userTurn(world);
    const mates = yield* MateService;
    const repository = yield* MateRepository;
    const delegation = yield* mates.delegate({
      caller: yield* mainCaller(mates),
      targetMateId: FRONTEND.projectId,
      brief: "Add multiply()",
      requestId: "multiply",
    });
    putTurn(world, FRONTEND.threadId, "turn-frontend", delegationMessage(delegation.id), "Done.");
    world.pendingStarts.set(MAIN.threadId, "earlier-start");

    const sweep = yield* Effect.forkChild(mates.evaluateDelegations({}));
    yield* TestClock.adjust("200 millis");
    const claimed = yield* repository.getDelegation(delegation.id);
    assert.isString(claimed?.reportMessageId);
    assert.isNull(claimed?.reportedAt);
    assert.lengthOf(reportsTo(world, MAIN.threadId), 0);
    yield* within(2_000, mates.stopAll({}));
    assert.isString((yield* repository.getDelegation(delegation.id))?.reportedAt);

    world.pendingStarts.delete(MAIN.threadId);
    yield* TestClock.adjust("200 millis");
    yield* Fiber.join(sweep);
    assert.lengthOf(reportsTo(world, MAIN.threadId), 0);
  }).pipe(Effect.provide(makeLayer(world)));
});

it.effect("proposing the same mate again after Not now creates a fresh answerable card", () => {
  const world = makeWorld();
  return Effect.gen(function* () {
    yield* seed;
    userTurn(world);
    const mates = yield* MateService;
    const main = yield* mainCaller(mates);
    const draft = {
      name: "Docs",
      role: "Documentation",
      scope: { projects: "all" as const, paths: [] },
    };
    const first = yield* mates.propose({ caller: main, draft });
    yield* mates.cardAction({
      threadId: MAIN.threadId,
      cardId: first.cardId,
      optionId: "dismiss",
    });
    const second = yield* mates.propose({ caller: main, draft });
    assert.notStrictEqual(second.cardId, first.cardId);
  }).pipe(Effect.provide(makeLayer(world)));
});

// ── The Alto gate ────────────────────────────────────────────────────

it.effect("turns in chats that are not mates never reach the Alto check", () => {
  const world = makeWorld();
  return Effect.gen(function* () {
    yield* seed;
    // A plain Hub: a coordinator thread with no mate profile.
    const hubThread = ThreadId.makeUnsafe("thread-plain-hub");
    yield* (yield* ProjectAgentRepository).saveConfig(
      {
        projectId: ProjectId.makeUnsafe("plain-hub"),
        coordinatorThreadId: hubThread,
        coordinatorName: "Hub",
        coordinatorModelSelection: model,
        limits: DEFAULT_PROJECT_AGENT_LIMITS,
        captureEnabled: true,
        enabled: true,
        automationId: null,
        revision: 1,
        createdAt: now,
        updatedAt: now,
        disabledAt: null,
      },
      null,
    );
    gate.requiresAlto = true;
    gate.granted = false;
    const mates = yield* MateService;
    for (const threadId of [ThreadId.makeUnsafe("thread-user-chat"), hubThread]) {
      assert.strictEqual(yield* mates.formatContextForTurn({ threadId, messageId: "m-1" }), "");
      assert.strictEqual(yield* mates.resolveCaller({ threadId, turnId: null }), null);
      assert.strictEqual(
        yield* mates.fullControlFor({ callerThreadId: threadId, targetThreadId: MAIN.threadId }),
        null,
      );
      yield* mates.noteControl({
        callerThreadId: threadId,
        targetThreadId: MAIN.threadId,
        action: "send",
      } as never);
    }
    assert.strictEqual(gate.checks, 0);

    // A mate's own chat is checked, and refused with the reason.
    assert.strictEqual(
      yield* mates.formatContextForTurn({ threadId: MAIN.threadId, messageId: "m-1" }),
      "",
    );
    const locked = yield* Effect.flip(
      mates.resolveCaller({ threadId: MAIN.threadId, turnId: null }),
    );
    assert.strictEqual(locked.code, "subscription-required");
    assert.isAbove(gate.checks, 0);
  }).pipe(Effect.provide(makeLayer(world)));
});

it.effect("the settle sweep makes no Alto check while no delegation concerns it", () => {
  const world = makeWorld();
  return Effect.gen(function* () {
    yield* seed;
    userTurn(world);
    gate.requiresAlto = true;
    gate.granted = false;
    const mates = yield* MateService;
    yield* mates.evaluateDelegations({});
    yield* mates.evaluateDelegations({ threadId: FRONTEND.threadId });
    assert.strictEqual(gate.checks, 0);

    gate.granted = true;
    const main = yield* mainCaller(mates);
    yield* mates.delegate({
      caller: main,
      targetMateId: FRONTEND.projectId,
      brief: "x",
      requestId: "x",
    });
    gate.checks = 0;
    // An event in a chat no delegation involves costs nothing either.
    yield* mates.evaluateDelegations({ threadId: ThreadId.makeUnsafe("thread-user-chat") });
    assert.strictEqual(gate.checks, 0);
    yield* mates.evaluateDelegations({});
    assert.strictEqual(gate.checks, 1);
  }).pipe(Effect.provide(makeLayer(world)));
});

/** Fails if `effect` has not finished within `ms` of real time (the test clock stays put). */
const within = <A, E, R>(ms: number, effect: Effect.Effect<A, E, R>) =>
  Effect.raceFirst(
    effect,
    Effect.promise(() => new Promise((resolve) => setTimeout(resolve, ms))).pipe(
      Effect.andThen(Effect.die(new Error(`did not finish within ${ms} ms`))),
    ),
  );

it.effect("after Alto lapses, Stop, cancel and Not now still work; starting work does not", () => {
  const world = makeWorld();
  return Effect.gen(function* () {
    yield* seed;
    userTurn(world);
    const mates = yield* MateService;
    const main = yield* mainCaller(mates);
    const toFrontend = yield* mates.delegate({
      caller: main,
      targetMateId: FRONTEND.projectId,
      brief: "Build it",
      requestId: "frontend",
    });
    const toQa = yield* mates.delegate({
      caller: main,
      targetMateId: QA.projectId,
      brief: "Check it",
      requestId: "qa",
    });
    const proposal = yield* mates.propose({
      caller: main,
      draft: { name: "Docs", role: "Docs", scope: { projects: "all", paths: [] } },
    });
    const accept = yield* mates.propose({
      caller: main,
      draft: { name: "Ops", role: "Ops", scope: { projects: "all", paths: [] } },
    });
    putTurn(world, FRONTEND.threadId, "turn-frontend", delegationMessage(toFrontend.id), null);
    world.shells.set(FRONTEND.threadId, {
      ...world.shells.get(FRONTEND.threadId),
      session: { activeTurnId: TurnId.makeUnsafe("turn-frontend") },
    });

    gate.requiresAlto = true;
    gate.granted = false;
    // A slow Account API: a sweep stuck on the check must not hold up Stop.
    let release!: () => void;
    gate.hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    const sweep = yield* Effect.forkChild(mates.evaluateDelegations({}));
    for (let spin = 0; spin < 1_000 && gate.checks === 0; spin += 1) yield* Effect.yieldNow;
    assert.strictEqual(gate.checks, 1);

    const cancelled = yield* within(2_000, mates.cancelDelegation({ delegationId: toQa.id }));
    assert.strictEqual(cancelled.state, "cancelled");
    const stopped = yield* within(2_000, mates.stopAll({ mateId: FRONTEND.projectId }));
    assert.deepStrictEqual(stopped.cancelledDelegationIds, [toFrontend.id]);
    assert.include(interruptedThreads(world), FRONTEND.threadId);
    const dismissed = yield* mates.cardAction({
      threadId: MAIN.threadId,
      cardId: proposal.cardId,
      optionId: "dismiss",
    });
    assert.deepStrictEqual(dismissed.createdMateIds, []);
    assert.strictEqual(gate.checks, 1);

    release();
    yield* Fiber.join(sweep);
    // Accepting or starting work stays locked.
    const created = yield* Effect.flip(
      mates.cardAction({ threadId: MAIN.threadId, cardId: accept.cardId, optionId: "create:0" }),
    );
    assert.strictEqual(created.code, "subscription-required");
  }).pipe(Effect.provide(makeLayer(world)));
});

it.effect("stopping one mate leaves what it handed on running and reports every id", () => {
  const world = makeWorld();
  return Effect.gen(function* () {
    yield* seed;
    userTurn(world);
    const mates = yield* MateService;
    yield* mates.update({ id: QA.projectId, autonomy: "auto" });
    const main = yield* mainCaller(mates);
    const toFrontend = yield* mates.delegate({
      caller: main,
      targetMateId: FRONTEND.projectId,
      brief: "Build and test",
      requestId: "frontend",
    });
    putTurn(world, FRONTEND.threadId, "turn-frontend", delegationMessage(toFrontend.id), null);
    const frontend = (yield* mates.resolveCaller({
      threadId: FRONTEND.threadId,
      turnId: "turn-frontend",
    }))!;
    const toQa = yield* mates.delegate({
      caller: frontend,
      targetMateId: QA.projectId,
      brief: "Run QA",
      requestId: "qa",
    });

    const one = yield* mates.stopAll({ mateId: FRONTEND.projectId });
    assert.deepStrictEqual(one.cancelledDelegationIds, [toFrontend.id]);
    const after = yield* mates.snapshot();
    assert.strictEqual(after.delegations.find((entry) => entry.id === toQa.id)?.state, "sent");
    const all = yield* mates.stopAll();
    assert.deepStrictEqual(all.cancelledDelegationIds, [toQa.id]);
  }).pipe(Effect.provide(makeLayer(world)));
});

it.effect("cancelling a hand-off leaves a same-root hand-off from another turn running", () => {
  const world = makeWorld();
  return Effect.gen(function* () {
    yield* seed;
    userTurn(world);
    const mates = yield* MateService;
    const repository = yield* MateRepository;
    const main = yield* mainCaller(mates);
    const toFrontend = yield* mates.delegate({
      caller: main,
      targetMateId: FRONTEND.projectId,
      brief: "Build it",
      requestId: "frontend",
    });
    putTurn(world, FRONTEND.threadId, "turn-frontend", delegationMessage(toFrontend.id), null);
    const parent = (yield* repository.getDelegation(toFrontend.id))!;
    // Frontend handed this on from another turn: another branch of the same root reached it.
    const other = {
      ...parent,
      id: "d-other-branch",
      requestId: `${FRONTEND.threadId}:turn-elsewhere`,
      depth: 3,
      fromMateId: FRONTEND.projectId,
      fromThreadId: FRONTEND.threadId,
      fromTurnId: "turn-elsewhere",
      toMateId: QA.projectId,
      toThreadId: QA.threadId,
      messageId: delegationMessage("d-other-branch"),
      state: "sent" as const,
      startedAt: parent.createdAt,
    };
    yield* repository.insertDelegation(other);

    yield* mates.cancelDelegation({ delegationId: toFrontend.id });
    const snapshot = yield* mates.snapshot();
    assert.strictEqual(snapshot.delegations.find((entry) => entry.id === other.id)?.state, "sent");
  }).pipe(Effect.provide(makeLayer(world)));
});

it.effect("stopping a task whose chat is still being created says so", () => {
  const world = makeWorld();
  return Effect.gen(function* () {
    yield* seed;
    yield* (yield* HubWorkRepository).submit({
      projectId: FRONTEND.projectId,
      requestId: "frontend-work",
      scopeKey: "frontend-source",
      fingerprint: "frontend-plan",
      records: [frontendTask("work-starting", 0, "starting", null)],
    });
    const mates = yield* MateService;
    const refused = yield* Effect.flip(mates.stopAll({ taskId: "work-starting" }));
    assert.strictEqual(refused.code, "conflict");
    assert.include(refused.message, "still starting");
  }).pipe(Effect.provide(makeLayer(world)));
});

it.effect("stopping a task this host does not have, or another mate's, is refused", () => {
  const world = makeWorld();
  return Effect.gen(function* () {
    yield* seed;
    yield* (yield* HubWorkRepository).submit({
      projectId: FRONTEND.projectId,
      requestId: "frontend-work",
      scopeKey: "frontend-source",
      fingerprint: "frontend-plan",
      records: [frontendTask("work-queued", 0, "queued", null)],
    });
    const mates = yield* MateService;
    const missing = yield* Effect.flip(mates.stopAll({ taskId: "work-missing" }));
    assert.strictEqual(missing.code, "not-found");
    const otherMate = yield* Effect.flip(
      mates.stopAll({ mateId: QA.projectId, taskId: "work-queued" }),
    );
    assert.strictEqual(otherMate.code, "not-found");
    const own = yield* mates.stopAll({ mateId: FRONTEND.projectId, taskId: "work-queued" });
    assert.deepStrictEqual(own.cancelledTaskIds, ["work-queued"]);
  }).pipe(Effect.provide(makeLayer(world)));
});

it.effect("an open SynMate stream distinguishes sign-out from loss of Alto", () => {
  const world = makeWorld();
  return Effect.gen(function* () {
    yield* seed;
    gate.requiresAlto = true;
    gate.granted = true;
    const mates = yield* MateService;
    const collect = () =>
      Effect.forkChild(
        mates.streamEvents().pipe(
          Stream.runCollect,
          Effect.map((events) => ({ ok: true as const, events })),
          Effect.catch((error) => Effect.succeed({ ok: false as const, code: error.code })),
        ),
      );

    // Sign-out ends it at once.
    const signedOut = yield* collect();
    for (let spin = 0; spin < 1_000 && gate.checks === 0; spin += 1) yield* Effect.yieldNow;
    yield* Effect.yieldNow;
    gate.revoke();
    assert.deepStrictEqual(yield* Fiber.join(signedOut), {
      ok: false,
      code: "sign-in-required",
    });

    // So does a lapse found by its periodic re-check.
    const lapsed = yield* collect();
    for (let spin = 0; spin < 1_000 && gate.checks < 2; spin += 1) yield* Effect.yieldNow;
    gate.granted = false;
    yield* TestClock.adjust("5 minutes");
    assert.deepStrictEqual(yield* Fiber.join(lapsed), {
      ok: false,
      code: "subscription-required",
    });

    // A host that does not require Alto keeps its stream.
    gate.requiresAlto = false;
    const free = yield* collect();
    yield* Effect.yieldNow;
    gate.revoke();
    yield* TestClock.adjust("10 minutes");
    yield* Effect.yieldNow;
    assert.isUndefined(free.pollUnsafe());
    yield* Fiber.interrupt(free);
  }).pipe(Effect.provide(makeLayer(world)));
});

// The user pressed Create mate (recorded as the card's answer; creating the Hub is out of this
// fixture's reach).
const recordCreated = (world: ReturnType<typeof makeWorld>, cardId: string) =>
  world.dispatched.push({
    type: "thread.activity.append",
    threadId: MAIN.threadId,
    activity: {
      id: `${cardId}:resolved`,
      kind: MATE_CARD_RESOLVED_ACTIVITY_KIND,
      payload: { cardId, optionId: "create:0" },
    },
  } as never);

it.effect("proposing an accepted mate again answers with the same card, not a second mate", () => {
  const world = makeWorld();
  return Effect.gen(function* () {
    yield* seed;
    userTurn(world);
    const mates = yield* MateService;
    const main = yield* mainCaller(mates);
    // Frontend is a live mate of the fixture: the accepted proposal's mate still exists.
    const draft = {
      name: "Frontend",
      role: "Frontend work",
      scope: { projects: "all" as const, paths: [] },
    };
    const first = yield* mates.propose({ caller: main, draft });
    recordCreated(world, first.cardId);
    const again = yield* mates.propose({ caller: main, draft });
    assert.strictEqual(again.cardId, first.cardId);
    assert.deepStrictEqual(again.existingMate, { id: FRONTEND.projectId, name: "Frontend" });
    const answered = yield* Effect.flip(
      mates.cardAction({ threadId: MAIN.threadId, cardId: again.cardId, optionId: "create:0" }),
    );
    assert.strictEqual(answered.code, "conflict");
  }).pipe(Effect.provide(makeLayer(world)));
});

it.effect("proposing a mate again after the user removed it shows a fresh answerable card", () => {
  const world = makeWorld();
  return Effect.gen(function* () {
    yield* seed;
    userTurn(world);
    const mates = yield* MateService;
    const main = yield* mainCaller(mates);
    const draft = {
      name: "QA",
      role: "Quality",
      scope: { projects: "all" as const, paths: [] },
    };
    const first = yield* mates.propose({ caller: main, draft });
    recordCreated(world, first.cardId);
    yield* mates.remove({ id: QA.projectId });

    const again = yield* mates.propose({ caller: main, draft });
    assert.notStrictEqual(again.cardId, first.cardId);
    assert.isUndefined(again.existingMate);
    const posted = world.dispatched.filter(
      (command) =>
        (command as { type?: string; activity?: { id?: string } }).type ===
          "thread.activity.append" &&
        (command as { activity?: { id?: string } }).activity?.id === again.cardId,
    );
    assert.lengthOf(posted, 1, "the fresh card is posted to the chat");
  }).pipe(Effect.provide(makeLayer(world)));
});

it.effect("a sibling still being dispatched is not taken for an abandoned one", () => {
  const world = makeWorld();
  return Effect.gen(function* () {
    yield* seed;
    userTurn(world);
    const mates = yield* MateService;
    yield* mates.update({ id: QA.projectId, autonomy: "auto" });
    const main = yield* mainCaller(mates);
    const toFrontend = yield* mates.delegate({
      caller: main,
      targetMateId: FRONTEND.projectId,
      brief: "Frontend part",
      requestId: "frontend",
    });
    // QA's thread still holds another pending start, so this dispatch waits for it.
    world.pendingStarts.set(QA.threadId, "msg-earlier");
    const toQa = yield* Effect.forkChild(
      mates.delegate({
        caller: main,
        targetMateId: QA.projectId,
        brief: "QA part",
        requestId: "qa",
      }),
    );
    yield* TestClock.adjust("200 millis");
    assert.lengthOf(turnStarts(world, QA.threadId), 0);

    // The asker's turn has ended and Frontend finished: QA is mid-dispatch, not abandoned.
    putTurn(world, FRONTEND.threadId, "turn-fe", delegationMessage(toFrontend.id), "Done.");
    yield* mates.evaluateDelegations({});
    assert.lengthOf(reportsTo(world, MAIN.threadId), 0);
    const during = yield* mates.snapshot();
    assert.strictEqual(
      during.delegations.find((entry) => entry.toMateId === QA.projectId)?.state,
      "sent",
    );

    world.pendingStarts.delete(QA.threadId);
    yield* TestClock.adjust("200 millis");
    const qa = yield* Fiber.join(toQa);
    assert.lengthOf(turnStarts(world, QA.threadId), 1);
    putTurn(world, QA.threadId, "turn-qa", delegationMessage(qa.id), "Checked.");
    yield* mates.evaluateDelegations({});
    const reports = reportsTo(world, MAIN.threadId);
    assert.lengthOf(reports, 1);
    assert.include(reports[0]!.message.text, "Checked.");
  }).pipe(Effect.provide(makeLayer(world)));
});

it.effect("the user's reactions toggle on mate chat messages, capped per message", () => {
  const world = makeWorld();
  return Effect.gen(function* () {
    yield* seed;
    userTurn(world);
    const mates = yield* MateService;
    const key = { threadId: MAIN.threadId, messageId: "msg-user" };
    const events = yield* mates
      .streamEvents()
      .pipe(Stream.take(3), Stream.runCollect, Effect.forkChild);
    yield* Effect.yieldNow;

    assert.deepStrictEqual(yield* mates.react({ ...key, emoji: "👍", on: true }), {
      ...key,
      emoji: ["👍"],
    });
    // Adding it again changes nothing; taking it back removes it.
    assert.deepStrictEqual((yield* mates.react({ ...key, emoji: "👍", on: true })).emoji, ["👍"]);
    yield* mates.react({ ...key, emoji: "🎉", on: true });
    assert.deepStrictEqual((yield* mates.react({ ...key, emoji: "👍", on: false })).emoji, ["🎉"]);

    const streamed = Array.from(yield* Fiber.join(events));
    assert.strictEqual(streamed[0]?.type, "snapshot");
    assert.deepStrictEqual(
      streamed
        .slice(1)
        .map((event) => (event.type === "reactions-updated" ? event.reactions : null)),
      [
        { ...key, emoji: ["👍"] },
        { ...key, emoji: ["👍", "🎉"] },
      ],
    );
    assert.deepStrictEqual((yield* mates.snapshot()).reactions, [{ ...key, emoji: ["🎉"] }]);

    // Text, a chat that is not a mate's, and a message the chat does not have are refused.
    const notEmoji = yield* Effect.flip(mates.react({ ...key, emoji: "ok", on: true }));
    assert.strictEqual(notEmoji.code, "invalid");
    const notMate = yield* Effect.flip(
      mates.react({
        threadId: ThreadId.makeUnsafe("thread-other"),
        messageId: "m",
        emoji: "👍",
        on: true,
      }),
    );
    assert.strictEqual(notMate.code, "not-found");
    const missing = yield* Effect.flip(
      mates.react({ threadId: MAIN.threadId, messageId: "msg-gone", emoji: "👍", on: true }),
    );
    assert.strictEqual(missing.code, "not-found");

    for (const emoji of ["😂", "❤️", "👎", "🚀", "👀", "✅", "🔥"]) {
      yield* mates.react({ ...key, emoji, on: true });
    }
    const full = yield* Effect.flip(mates.react({ ...key, emoji: "🙏", on: true }));
    assert.strictEqual(full.code, "limit");
    assert.lengthOf((yield* mates.snapshot()).reactions?.[0]?.emoji ?? [], 8);
  }).pipe(Effect.provide(makeLayer(world)));
});

it.effect("keeps a heart mascot readable by hosts with the previous mascot schema", () => {
  const world = makeWorld();
  return Effect.gen(function* () {
    yield* seed;
    const mates = yield* MateService;
    const sql = yield* SqlClient.SqlClient;
    const repository = yield* MateRepository;
    const id = FRONTEND.projectId;
    const profile = yield* repository.getProfile(id);
    assert.ok(profile);
    const scope = { projects: [QA.projectId], paths: ["src/**"] };
    const heart = { shape: "heart", color: "#1a80fa" } as const;
    yield* repository.upsertProfile({ ...profile, mascot: heart, scope });

    const [persisted] = yield* sql<{ shape: string; color: string; scope: string }>`
      SELECT mascot_shape AS shape, mascot_color AS color, scope_json AS scope
      FROM mate_profiles WHERE project_id = ${id}
    `;
    assert.ok(persisted);
    const readLegacyMascot = Schema.decodeUnknownSync(
      Schema.Struct({
        shape: Schema.Literals(MATE_MASCOT_SHAPES.filter((shape) => shape !== "heart")),
        color: MateMascotColor,
      }),
    );
    assert.deepStrictEqual(readLegacyMascot(persisted), { shape: "circle", color: heart.color });
    assert.deepStrictEqual(
      Schema.decodeUnknownSync(Schema.fromJsonString(MateScope))(persisted.scope),
      scope,
    );

    const snapshot = yield* mates.snapshot();
    const listed = snapshot.mates.find((mate) => mate.id === id);
    assert.deepStrictEqual(listed?.mascot, heart);
    assert.deepStrictEqual(listed?.scope, scope);

    const square = { shape: "square", color: heart.color } as const;
    yield* repository.upsertProfile({ ...profile, mascot: square, scope });
    const changed = (yield* mates.snapshot()).mates.find((mate) => mate.id === id);
    assert.deepStrictEqual(changed?.mascot, square);
    assert.deepStrictEqual(changed?.scope, scope);
  }).pipe(Effect.provide(makeLayer(world)));
});

it.effect("a model picked in a mate's chat is saved for its next turn and moves the chat", () => {
  const world = makeWorld();
  return Effect.gen(function* () {
    yield* seed;
    const mates = yield* MateService;
    const next = {
      provider: "claudeAgent",
      instanceId: "claudeAgent",
      model: "claude-opus-5-5",
    } as unknown as ModelSelection;

    const updated = yield* mates.update({ id: MAIN.projectId, modelSelection: next });
    assert.deepEqual(updated.modelSelection, next);
    // Saved without spending a check-in: the next turn starts on it.
    assert.deepEqual(world.configureCalls, [
      { coordinatorModelSelection: next, options: { rebindOnNextTurn: true } },
    ]);
    const moves = () =>
      world.dispatched.filter(
        (command) => command.type === "thread.meta.update" && command.threadId === MAIN.threadId,
      );
    assert.deepEqual(
      moves().map((command) =>
        command.type === "thread.meta.update" ? command.modelSelection : null,
      ),
      [next],
    );

    // A chat already on the saved engine is left alone.
    world.shells.set(MAIN.threadId, { ...world.shells.get(MAIN.threadId), modelSelection: next });
    yield* mates.update({ id: MAIN.projectId, modelSelection: next });
    assert.strictEqual(moves().length, 1);
  }).pipe(Effect.provide(makeLayer(world)));
});

it.effect("marking a mate read or unread is kept on the mate and published", () => {
  const world = makeWorld();
  return Effect.gen(function* () {
    yield* seed;
    const mates = yield* MateService;
    const before = (yield* mates.snapshot()).mates.find((mate) => mate.id === FRONTEND.projectId);
    assert.isUndefined(before?.readAt);
    assert.isUndefined(before?.markedUnread);

    const read = yield* mates.markRead({ mateId: FRONTEND.projectId, unread: false });
    assert.isString(read.readAt);
    assert.strictEqual(read.markedUnread, false);
    const unread = yield* mates.markRead({ mateId: FRONTEND.projectId, unread: true });
    assert.strictEqual(unread.markedUnread, true);
    const listed = (yield* mates.snapshot()).mates.find((mate) => mate.id === FRONTEND.projectId);
    assert.strictEqual(listed?.markedUnread, true);
    assert.strictEqual(listed?.readAt, unread.readAt);
    // Other mates keep no mark.
    assert.isUndefined(
      (yield* mates.snapshot()).mates.find((mate) => mate.id === QA.projectId)?.readAt,
    );

    const gone = yield* Effect.flip(
      mates.markRead({ mateId: ProjectId.makeUnsafe("mate-gone"), unread: false }),
    );
    assert.strictEqual(gone.code, "not-found");
  }).pipe(Effect.provide(makeLayer(world)));
});

it.effect("a mate's last word skips its silent check-in replies", () => {
  const world = makeWorld();
  return Effect.gen(function* () {
    yield* seed;
    const mates = yield* MateService;
    const messages = yield* ProjectionThreadMessageRepository;
    const lastSpokeAt = () =>
      mates
        .snapshot()
        .pipe(
          Effect.map(
            (snapshot) =>
              snapshot.mates.find((mate) => mate.id === FRONTEND.projectId)?.lastSpokeAt,
          ),
        );
    const reply = (messageId: string, text: string, createdAt: string) =>
      messages.upsert({
        messageId: MessageId.makeUnsafe(messageId),
        threadId: FRONTEND.threadId,
        turnId: null,
        role: "assistant",
        text,
        isStreaming: false,
        source: "native",
        createdAt,
        updatedAt: createdAt,
      });

    assert.strictEqual(yield* lastSpokeAt(), null);
    yield* reply("spoke", "Shipped the change.", "2026-12-01T10:00:00.000Z");
    yield* reply("wake", "SILENT", "2026-12-01T11:00:00.000Z");
    assert.strictEqual(yield* lastSpokeAt(), "2026-12-01T10:00:00.000Z");
  }).pipe(Effect.provide(makeLayer(world)));
});

it.effect("removing a mate drops its chat's reactions and read mark", () => {
  const world = makeWorld();
  return Effect.gen(function* () {
    yield* seed;
    world.messages.get(FRONTEND.threadId)!.push({ id: "msg-frontend", role: "assistant" });
    const mates = yield* MateService;
    const repository = yield* MateRepository;
    yield* mates.react({
      threadId: FRONTEND.threadId,
      messageId: "msg-frontend",
      emoji: "🎉",
      on: true,
    });
    yield* mates.markRead({ mateId: FRONTEND.projectId, unread: true });
    yield* mates.remove({ id: FRONTEND.projectId });
    assert.deepStrictEqual(yield* repository.listReactions(), []);
    assert.isNull(yield* repository.getReadMark(FRONTEND.projectId));
  }).pipe(Effect.provide(makeLayer(world)));
});

// ── Approval rules ───────────────────────────────────────────────────

/** A Codex command approval, as its `request.opened` event carries it. */
const codexCommand = (threadId: ThreadId, requestId: string, command: string) => ({
  threadId,
  requestId,
  provider: "codex",
  requestType: "command_execution_approval",
  args: { threadId: "codex-thread", turnId: "codex-turn", itemId: "item-1", command, cwd: "/repo" },
});

const approvalAnswers = (world: World) =>
  world.dispatched.filter(
    (command): command is Extract<OrchestrationCommand, { type: "thread.approval.respond" }> =>
      command.type === "thread.approval.respond",
  );

const ruleLines = (world: World) =>
  world.dispatched.flatMap((command) =>
    command.type === "thread.activity.append" &&
    command.activity.kind === MATE_RULE_ALLOWED_ACTIVITY_KIND
      ? [command]
      : [],
  );

it.effect(
  "Always allow keeps the exact command as the mate's rule, from the request itself",
  () => {
    const world = makeWorld();
    return Effect.gen(function* () {
      yield* seed;
      const mates = yield* MateService;
      const requestId = ApprovalRequestId.makeUnsafe("req-1");
      yield* mates.noteApprovalOpened(
        codexCommand(FRONTEND.threadId, "req-1", "  bun run test \n"),
      );
      yield* mates.noteApprovalRequested({
        threadId: FRONTEND.threadId,
        requestId,
        turnId: TurnId.makeUnsafe("turn-1"),
      });
      // No rule yet: the request asks the user.
      assert.lengthOf(approvalAnswers(world), 0);

      const mate = yield* mates.addRule({ threadId: FRONTEND.threadId, requestId });
      assert.deepStrictEqual(
        mate.rules?.map((rule) => [rule.kind, rule.command]),
        [["command", "bun run test"]],
      );
      // Making the rule does not answer the request; the user's own approval does.
      assert.lengthOf(approvalAnswers(world), 0);
      // Other mates have none, and the snapshot carries them.
      const snapshot = yield* mates.snapshot();
      assert.deepStrictEqual(snapshot.mates.find((entry) => entry.id === QA.projectId)?.rules, []);
      assert.lengthOf(
        snapshot.mates.find((entry) => entry.id === FRONTEND.projectId)?.rules ?? [],
        1,
      );

      // Only a request the provider raised can become a rule: never a made-up id.
      const unknown = yield* Effect.flip(
        mates.addRule({
          threadId: FRONTEND.threadId,
          requestId: ApprovalRequestId.makeUnsafe("x"),
        }),
      );
      assert.strictEqual(unknown.code, "invalid");

      const removed = yield* mates.removeRule({
        mateId: FRONTEND.projectId,
        command: "bun run test",
      });
      assert.deepStrictEqual(removed.rules, []);
    }).pipe(Effect.provide(makeLayer(world)));
  },
);

it.effect("a rule approves its exact command once, in the mate's chat and its tasks", () => {
  const world = makeWorld();
  return Effect.gen(function* () {
    yield* seed;
    const repository = yield* MateRepository;
    yield* repository.addRule({
      projectId: FRONTEND.projectId,
      kind: "command",
      command: "bun run test",
      createdAt: now,
    });
    const worker = ThreadId.makeUnsafe("worker-frontend");
    yield* (yield* HubWorkRepository).submit({
      projectId: FRONTEND.projectId,
      requestId: "frontend-work",
      scopeKey: "frontend-source",
      fingerprint: "frontend-plan",
      records: [frontendTask("work-1", 0, "working", worker)],
    });
    const mates = yield* MateService;

    // The activity first, then the provider's request (either order works).
    yield* mates.noteApprovalRequested({
      threadId: FRONTEND.threadId,
      requestId: ApprovalRequestId.makeUnsafe("req-chat"),
      turnId: TurnId.makeUnsafe("turn-chat"),
      lifecycleGeneration: "gen-1",
    });
    yield* mates.noteApprovalOpened(codexCommand(FRONTEND.threadId, "req-chat", "bun run test"));
    // A task thread of the same mate: provider request first.
    yield* mates.noteApprovalOpened(codexCommand(worker, "req-task", " bun run test"));
    yield* mates.noteApprovalRequested({
      threadId: worker,
      requestId: ApprovalRequestId.makeUnsafe("req-task"),
      turnId: TurnId.makeUnsafe("turn-task"),
    });
    // Repeated events answer nothing twice.
    yield* mates.noteApprovalRequested({
      threadId: worker,
      requestId: ApprovalRequestId.makeUnsafe("req-task"),
      turnId: TurnId.makeUnsafe("turn-task"),
    });

    const answers = approvalAnswers(world);
    assert.deepStrictEqual(
      answers.map((answer) => [answer.threadId, answer.requestId, answer.decision]),
      [
        [FRONTEND.threadId, "req-chat", "accept"],
        [worker, "req-task", "accept"],
      ],
    );
    assert.strictEqual(answers[0]!.lifecycleGeneration, "gen-1");
    const lines = ruleLines(world);
    assert.deepStrictEqual(
      lines.map((line) => [line.threadId, line.activity.summary, line.activity.turnId]),
      [
        [FRONTEND.threadId, "Allowed by a rule: bun run test", "turn-chat"],
        [worker, "Allowed by a rule: bun run test", "turn-task"],
      ],
    );
  }).pipe(Effect.provide(makeLayer(world)));
});

it.effect("a rule never answers another command, kind, provider, mate or thread", () => {
  const world = makeWorld();
  return Effect.gen(function* () {
    yield* seed;
    const repository = yield* MateRepository;
    yield* repository.addRule({
      projectId: FRONTEND.projectId,
      kind: "command",
      command: "bun run test",
      createdAt: now,
    });
    const mates = yield* MateService;
    const ask = (
      threadId: ThreadId,
      requestId: string,
      opened: { readonly provider: string; readonly requestType: string; readonly args: unknown },
    ) =>
      Effect.gen(function* () {
        yield* mates.noteApprovalOpened({ ...opened, threadId, requestId });
        yield* mates.noteApprovalRequested({
          threadId,
          requestId: ApprovalRequestId.makeUnsafe(requestId),
          turnId: null,
        });
      });
    const codex = (command: string) => codexCommand(FRONTEND.threadId, "", command);
    // Not exactly the command: a prefix, an extension, a different spacing inside, a glob.
    yield* ask(FRONTEND.threadId, "r1", codex("bun run test && rm -rf /"));
    yield* ask(FRONTEND.threadId, "r2", codex("bun run"));
    yield* ask(FRONTEND.threadId, "r3", codex("bun  run test"));
    yield* ask(FRONTEND.threadId, "r4", codex("bun run tes*"));
    // The same command asking for network access is more than the command.
    yield* ask(FRONTEND.threadId, "r5", {
      ...codex("bun run test"),
      args: { command: "bun run test", networkApprovalContext: { host: "example.com" } },
    });
    // Not a command approval.
    yield* ask(FRONTEND.threadId, "r6", {
      ...codex("bun run test"),
      requestType: "file_change_approval",
    });
    // A provider whose request does not carry the exact command.
    yield* ask(FRONTEND.threadId, "r7", {
      ...codex("bun run test"),
      provider: "opencode",
      args: { command: "bun run test" },
    });
    // Another mate's chat, and a thread no mate owns.
    yield* ask(QA.threadId, "r8", codex("bun run test"));
    yield* ask(ThreadId.makeUnsafe("thread-plain"), "r9", codex("bun run test"));
    assert.lengthOf(approvalAnswers(world), 0);
    assert.lengthOf(ruleLines(world), 0);

    // A request the user made a rule from is theirs to answer, also when it is seen again.
    yield* mates.noteApprovalOpened(codexCommand(QA.threadId, "r10", "bun run lint"));
    yield* mates.noteApprovalRequested({
      threadId: QA.threadId,
      requestId: ApprovalRequestId.makeUnsafe("r10"),
      turnId: null,
    });
    yield* mates.addRule({ threadId: QA.threadId, requestId: ApprovalRequestId.makeUnsafe("r10") });
    yield* mates.noteApprovalRequested({
      threadId: QA.threadId,
      requestId: ApprovalRequestId.makeUnsafe("r10"),
      turnId: null,
    });
    assert.lengthOf(approvalAnswers(world), 0);

    // An answered request is forgotten: it can no longer become a rule.
    yield* mates.noteApprovalResolved({ threadId: FRONTEND.threadId, requestId: "r2" });
    const answered = yield* Effect.flip(
      mates.addRule({ threadId: FRONTEND.threadId, requestId: ApprovalRequestId.makeUnsafe("r2") }),
    );
    assert.strictEqual(answered.code, "invalid");
    // Nor can a request that never qualified.
    const network = yield* Effect.flip(
      mates.addRule({ threadId: FRONTEND.threadId, requestId: ApprovalRequestId.makeUnsafe("r5") }),
    );
    assert.strictEqual(network.code, "invalid");
  }).pipe(Effect.provide(makeLayer(world)));
});

it.effect(
  "removing a rule makes its command ask again, and removing the mate drops its rules",
  () => {
    const world = makeWorld();
    return Effect.gen(function* () {
      yield* seed;
      const repository = yield* MateRepository;
      yield* repository.addRule({
        projectId: FRONTEND.projectId,
        kind: "command",
        command: "bun run test",
        createdAt: now,
      });
      const mates = yield* MateService;
      yield* mates.removeRule({ mateId: FRONTEND.projectId, command: "bun run test" });
      yield* mates.noteApprovalOpened(codexCommand(FRONTEND.threadId, "r1", "bun run test"));
      yield* mates.noteApprovalRequested({
        threadId: FRONTEND.threadId,
        requestId: ApprovalRequestId.makeUnsafe("r1"),
        turnId: null,
      });
      assert.lengthOf(approvalAnswers(world), 0);

      yield* mates.addRule({
        threadId: FRONTEND.threadId,
        requestId: ApprovalRequestId.makeUnsafe("r1"),
      });
      assert.lengthOf(yield* repository.listRules(FRONTEND.projectId), 1);
      yield* mates.remove({ id: FRONTEND.projectId });
      assert.deepStrictEqual(yield* repository.listRules(FRONTEND.projectId), []);

      const gone = yield* Effect.flip(
        mates.removeRule({ mateId: ProjectId.makeUnsafe("mate-gone"), command: "bun run test" }),
      );
      assert.strictEqual(gone.code, "not-found");
    }).pipe(Effect.provide(makeLayer(world)));
  },
);

// ── Own tasks: the word owed when they end, and the steps a mate starts on its own ──

const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
const frontendWakeId = AutomationId.makeUnsafe("frontend-hub-wake");

/** The user asked Frontend for work in its own chat (`msg-fe`, turn `turn-fe`, answered). */
function frontendRequest(world: World) {
  const at = minutesAgo(10);
  world.messages.get(FRONTEND.threadId)!.push(
    {
      id: MessageId.makeUnsafe("msg-fe"),
      role: "user",
      text: "Fix the picker so it keeps the provider",
      attachments: [],
      turnId: TurnId.makeUnsafe("turn-fe"),
      streaming: false,
      createdAt: at,
      updatedAt: at,
    },
    {
      id: MessageId.makeUnsafe("reply-turn-fe"),
      role: "assistant",
      text: "Started a task for the fix; I'll report here when it ends.",
      turnId: TurnId.makeUnsafe("turn-fe"),
      streaming: false,
      createdAt: at,
      updatedAt: at,
    },
  );
  world.turns.get(FRONTEND.threadId)!.push({
    threadId: FRONTEND.threadId,
    turnId: TurnId.makeUnsafe("turn-fe"),
    pendingMessageId: MessageId.makeUnsafe("msg-fe"),
    state: "completed",
    requestedAt: at,
    completedAt: at,
    assistantMessageId: MessageId.makeUnsafe("reply-turn-fe"),
  });
}

/** A turn of Frontend's chat woken by the Hub (an automation message), answered with `reply`. */
function frontendWake(world: World, turnId: string, minutes: number, reply: string) {
  const at = minutesAgo(minutes);
  const messageId = MessageId.makeUnsafe(`wake-${turnId}`);
  world.messages.get(FRONTEND.threadId)!.push(
    {
      id: messageId,
      role: "user",
      text: `Automation: Watch this hub.\nAutomation ID: ${frontendWakeId}`,
      attachments: [],
      turnId: TurnId.makeUnsafe(turnId),
      dispatchOrigin: "automation",
      streaming: false,
      createdAt: at,
      updatedAt: at,
    },
    {
      id: MessageId.makeUnsafe(`reply-${turnId}`),
      role: "assistant",
      text: reply,
      turnId: TurnId.makeUnsafe(turnId),
      streaming: false,
      createdAt: at,
      updatedAt: at,
    },
  );
  world.turns.get(FRONTEND.threadId)!.push({
    threadId: FRONTEND.threadId,
    turnId: TurnId.makeUnsafe(turnId),
    pendingMessageId: messageId,
    state: "completed",
    requestedAt: at,
    completedAt: at,
    assistantMessageId: MessageId.makeUnsafe(`reply-${turnId}`),
  });
}

/** A task Frontend started for `msg-fe` in turn `turnId`, ended `minutes` ago. */
function ownTask(
  id: string,
  taskIndex: number,
  turnId: string,
  state: HubWorkRecord["state"],
  minutes: number,
): HubWorkRecord {
  const at = minutesAgo(minutes);
  return {
    ...frontendTask(id, taskIndex, state, ThreadId.makeUnsafe(`worker-${id}`)),
    delegationTurnId: TurnId.makeUnsafe(turnId),
    resultSummary: `Did ${id}.`,
    sourceMessages: [
      {
        threadId: FRONTEND.threadId,
        messageId: MessageId.makeUnsafe("msg-fe"),
        turnId: TurnId.makeUnsafe("turn-fe"),
        text: "Fix the picker so it keeps the provider",
        attachments: [],
        createdAt: minutesAgo(10),
        updatedAt: minutesAgo(10),
      },
    ],
    createdAt: at,
    updatedAt: at,
  };
}

it.effect("starts a recap turn when a mate's own task ended and its wake stayed silent", () => {
  const world = makeWorld();
  return Effect.gen(function* () {
    yield* seed;
    frontendRequest(world);
    yield* (yield* HubWorkRepository).submit({
      projectId: FRONTEND.projectId,
      requestId: "frontend-work",
      scopeKey: "frontend-source",
      fingerprint: "frontend-plan",
      records: [ownTask("work-a", 0, "turn-fe", "idle", 5)],
    });
    frontendWake(world, "turn-wake", 4, "SILENT");
    world.shells.set(ThreadId.makeUnsafe("worker-work-a"), {
      id: ThreadId.makeUnsafe("worker-work-a"),
      branch: "fix-picker",
      session: null,
      latestTurn: { state: "completed" },
      lastKnownPr: {
        number: 12,
        title: "Fix the picker",
        url: "https://github.com/o/r/pull/12",
        baseBranch: "main",
        headBranch: "fix-picker",
        state: "open",
        mergeability: "mergeable",
      },
    });
    const mates = yield* MateService;

    // Every turn's context tells the mate it still owes the user a word, and how to go on.
    const context = yield* mates.formatContextForTurn({
      threadId: FRONTEND.threadId,
      messageId: "msg-next",
    });
    assert.include(context, "Finished work (Synara's record of tasks you started");
    assert.include(
      context,
      'Task "Task work-a": finished. Observed by Synara: PR #12 open, mergeable (https://github.com/o/r/pull/12); branch fix-picker; last turn completed. Result: Did work-a.',
    );
    assert.include(context, 'contextMessageIds ["msg-fe"]');
    assert.include(context, "2 of 2 steps you may start on your own are left");

    yield* mates.evaluateOwnTasks();
    const [first] = turnStarts(world, FRONTEND.threadId);
    assert.isDefined(first);
    assert.match(first!.message.messageId, /^mates:report:own:msg-fe:[0-9a-f]+:0$/u);
    assert.strictEqual(first!.dispatchOrigin, "agent");
    assert.match(
      first!.message.text,
      /^Mates report: tasks you started have ended and you have not told the user yet\./u,
    );
    assert.notInclude(first!.message.text, "SILENT");
    // The recap turn stands for the user's request, so it may start the next step.
    assert.deepStrictEqual(
      (yield* mates.delegatedSources(first!.message.messageId))?.map((source) => source.messageId),
      ["msg-fe"],
    );

    // A recap turn that stays silent gets one more try; then Synara writes the message itself.
    putTurn(
      world,
      FRONTEND.threadId,
      "turn-recap-1",
      first!.message.messageId,
      "SILENT",
      minutesAgo(1),
    );
    yield* mates.evaluateOwnTasks();
    const second = turnStarts(world, FRONTEND.threadId)[1];
    assert.match(second!.message.messageId, /:1$/u);
    putTurn(world, FRONTEND.threadId, "turn-recap-2", second!.message.messageId, "", minutesAgo(0));
    const published = yield* mates.streamEvents().pipe(
      Stream.filter(
        (event) => event.type === "mate-upserted" && event.mate.id === FRONTEND.projectId,
      ),
      Stream.take(1),
      Stream.runCollect,
      Effect.forkChild,
    );
    yield* Effect.yieldNow;
    yield* mates.evaluateOwnTasks();
    assert.lengthOf(turnStarts(world, FRONTEND.threadId), 2);
    const imports = () =>
      world.dispatched.filter(
        (command): command is Extract<OrchestrationCommand, { type: "thread.messages.import" }> =>
          command.type === "thread.messages.import" && command.threadId === FRONTEND.threadId,
      );
    assert.lengthOf(imports(), 1);
    const [fallback] = imports()[0]!.messages;
    assert.strictEqual(fallback!.role, "assistant");
    assert.match(fallback!.messageId, /^mates:recap:msg-fe:[0-9a-f]+$/u);
    assert.strictEqual(
      fallback!.text,
      "Task work-a ended: [PR #12](https://github.com/o/r/pull/12).",
    );
    // Clients outside the chat learn the mate spoke, so they can mark the report unread.
    const [upserted] = Array.from(yield* Fiber.join(published));
    assert.strictEqual(
      upserted?.type === "mate-upserted" ? upserted.mate.lastSpokeAt : null,
      fallback!.createdAt,
    );
    // Written once: the message counts as the mate's word about these tasks.
    yield* mates.evaluateOwnTasks();
    assert.lengthOf(imports(), 1);
    assert.lengthOf(turnStarts(world, FRONTEND.threadId), 2);
  }).pipe(Effect.provide(makeLayer(world)));
});

it.effect(
  "an unrelated chat leaves a recap owed, and the same worker's follow-up earns a new one",
  () => {
    const world = makeWorld();
    return Effect.gen(function* () {
      yield* seed;
      frontendRequest(world);
      yield* submitOwnTasks([ownTask("work-a", 0, "turn-fe", "idle", 9)]);
      workerTurn(world, "work-a", "completed", 9);
      putTurn(
        world,
        FRONTEND.threadId,
        "turn-chat",
        "msg-unrelated",
        "It's Tuesday.",
        minutesAgo(8),
      );
      const mates = yield* MateService;

      yield* mates.evaluateOwnTasks();
      const [first] = turnStarts(world, FRONTEND.threadId);
      assert.isDefined(first);
      putTurn(
        world,
        FRONTEND.threadId,
        "turn-first-recap",
        first!.message.messageId,
        "Picker fixed.",
        minutesAgo(7),
      );
      yield* mates.evaluateOwnTasks();
      assert.lengthOf(turnStarts(world, FRONTEND.threadId), 1);

      workerTurn(world, "work-a", "completed", 4);
      yield* hubSettles("work-a", "idle", 4);
      yield* mates.evaluateOwnTasks();
      const starts = turnStarts(world, FRONTEND.threadId);
      assert.lengthOf(starts, 2);
      assert.notEqual(starts[1]!.message.messageId, first!.message.messageId);
      assert.match(starts[1]!.message.messageId, /:0$/u);
    }).pipe(Effect.provide(makeLayer(world)));
  },
);

/** Worker `worker-<id>`'s last turn, requested `minutes` ago, as its chat's projection shows it. */
function workerTurn(
  world: World,
  id: string,
  state: "running" | "interrupted" | "completed",
  minutes: number,
) {
  const threadId = ThreadId.makeUnsafe(`worker-${id}`);
  world.shells.set(threadId, {
    id: threadId,
    projectId: FRONTEND.projectId,
    branch: null,
    session: null,
    latestTurn: {
      turnId: TurnId.makeUnsafe(`turn-${id}-${minutes}`),
      state,
      requestedAt: minutesAgo(minutes),
      startedAt: minutesAgo(minutes),
      completedAt: state === "running" ? null : minutesAgo(minutes),
      assistantMessageId: null,
    },
    lastKnownPr: null,
  });
}

/** The user pressed Stop on `turnId` in `threadId` `minutes` ago, as the projection records it. */
function userStop(world: World, threadId: ThreadId, turnId: string, minutes: number) {
  world.activities.set(threadId, [
    ...(world.activities.get(threadId) ?? []),
    {
      id: `stop-${turnId}`,
      turnId: TurnId.makeUnsafe(turnId),
      tone: "info",
      kind: "turn.stop-requested",
      summary: "Stop requested",
      payload: { requestedBy: "user" },
      createdAt: minutesAgo(minutes),
    },
  ]);
}

/** The Hub saw the task's worker go quiet `minutes` ago (a Stop leaves it idle). */
const hubSettles = (id: string, state: HubWorkRecord["state"], minutes: number) =>
  Effect.gen(function* () {
    const hub = yield* HubWorkRepository;
    const latest = (yield* hub.get(id))!;
    yield* hub.save({
      record: {
        ...latest,
        state,
        slotHeld: false,
        admittedAt: null,
        updatedAt: minutesAgo(minutes),
        revision: latest.revision + 1,
      },
      expectedRevision: latest.revision,
    });
  });

/** Messages Synara wrote in Frontend's chat itself because every recap turn stayed silent. */
const recapFallbacks = (world: World) =>
  world.dispatched.filter(
    (command) =>
      command.type === "thread.messages.import" && command.threadId === FRONTEND.threadId,
  );

const submitOwnTasks = (records: readonly HubWorkRecord[]) =>
  Effect.gen(function* () {
    yield* (yield* HubWorkRepository).submit({
      projectId: FRONTEND.projectId,
      requestId: "frontend-work",
      scopeKey: "frontend-source",
      fingerprint: "frontend-plan",
      records,
    });
  });

const frontendContext = (mates: MateServiceShape) =>
  mates.formatContextForTurn({ threadId: FRONTEND.threadId, messageId: "msg-next" });

it.effect("uses observed facts once when the pending recap's provider failed to start", () => {
  const world = makeWorld();
  return Effect.gen(function* () {
    yield* seed;
    frontendRequest(world);
    yield* submitOwnTasks([ownTask("work-a", 0, "turn-fe", "completed", 5)]);
    workerTurn(world, "work-a", "completed", 9);
    const mates = yield* MateService;
    yield* mates.evaluateOwnTasks();
    const threadId = FRONTEND.threadId;
    const [first] = turnStarts(world, threadId);
    const requestedAt = minutesAgo(1);
    world.turns.get(threadId)!.push({
      threadId,
      turnId: null,
      pendingMessageId: first!.message.messageId,
      state: "pending",
      requestedAt,
      completedAt: null,
      assistantMessageId: null,
    });
    const failure = { kind: "provider.turn.start.failed", turnId: null };
    world.activities.set(threadId, [{ ...failure, createdAt: minutesAgo(3) }]);
    yield* mates.evaluateOwnTasks();
    assert.lengthOf(recapFallbacks(world), 0);
    world.activities.set(threadId, [{ ...failure, createdAt: requestedAt }]);
    yield* mates.evaluateOwnTasks();
    yield* mates.evaluateOwnTasks();
    assert.lengthOf(recapFallbacks(world), 1);
    assert.lengthOf(turnStarts(world, threadId), 1);
  }).pipe(Effect.provide(makeLayer(world)));
});

it.effect("after Stop all a mate never recaps the stopped work or what ended before it", () => {
  const world = makeWorld();
  return Effect.gen(function* () {
    yield* seed;
    frontendRequest(world);
    yield* submitOwnTasks([
      ownTask("work-a", 0, "turn-fe", "working", 8),
      ownTask("work-b", 1, "turn-fe", "completed", 5),
    ]);
    workerTurn(world, "work-a", "running", 8);
    workerTurn(world, "work-b", "completed", 9);
    const mates = yield* MateService;
    // work-b ended while work-a runs: the mate may stay silent until work-a ends.
    yield* mates.evaluateOwnTasks();
    assert.lengthOf(turnStarts(world, FRONTEND.threadId), 0);

    const stopped = yield* mates.stopAll();
    assert.include(stopped.interruptedThreadIds, ThreadId.makeUnsafe("worker-work-a"));
    // The interrupt lands and the Hub leaves the stopped task idle, past the recap's grace.
    workerTurn(world, "work-a", "interrupted", 8);
    yield* hubSettles("work-a", "idle", 2);
    for (let sweep = 0; sweep < 3; sweep += 1) yield* mates.evaluateOwnTasks();
    assert.lengthOf(turnStarts(world, FRONTEND.threadId), 0);
    assert.lengthOf(recapFallbacks(world), 0);
    // Nor does the mate's next turn hear that the stopped work finished.
    assert.notInclude(yield* frontendContext(mates), "Finished work (");
  }).pipe(Effect.provide(makeLayer(world)));
});

it.effect(
  "Stop on one task keeps it out of the recap; its finished sibling is recapped once",
  () => {
    const world = makeWorld();
    return Effect.gen(function* () {
      yield* seed;
      frontendRequest(world);
      yield* submitOwnTasks([
        ownTask("work-a", 0, "turn-fe", "working", 8),
        ownTask("work-b", 1, "turn-fe", "completed", 5),
      ]);
      workerTurn(world, "work-a", "running", 8);
      workerTurn(world, "work-b", "completed", 9);
      const mates = yield* MateService;

      yield* mates.stopAll({ mateId: FRONTEND.projectId, taskId: "work-a" });
      assert.deepStrictEqual(interruptedThreads(world), [ThreadId.makeUnsafe("worker-work-a")]);
      workerTurn(world, "work-a", "interrupted", 8);
      yield* hubSettles("work-a", "idle", 2);

      yield* mates.evaluateOwnTasks();
      const starts = turnStarts(world, FRONTEND.threadId);
      assert.lengthOf(starts, 1);
      assert.include(starts[0]!.message.text, '"Task work-b": completed');
      assert.notInclude(starts[0]!.message.text, "Task work-a");
      // The mate answered: the completed task is not recapped again.
      putTurn(
        world,
        FRONTEND.threadId,
        "turn-recap-1",
        starts[0]!.message.messageId,
        "PR is up.",
        minutesAgo(0),
      );
      yield* mates.evaluateOwnTasks();
      yield* mates.evaluateOwnTasks();
      assert.lengthOf(turnStarts(world, FRONTEND.threadId), 1);
      assert.lengthOf(recapFallbacks(world), 0);
    }).pipe(Effect.provide(makeLayer(world)));
  },
);

it.effect("a recap turn the user stopped is not tried again and gets no fallback", () => {
  const world = makeWorld();
  return Effect.gen(function* () {
    yield* seed;
    frontendRequest(world);
    yield* submitOwnTasks([ownTask("work-a", 0, "turn-fe", "completed", 5)]);
    workerTurn(world, "work-a", "completed", 9);
    const mates = yield* MateService;
    yield* mates.evaluateOwnTasks();
    const [first] = turnStarts(world, FRONTEND.threadId);
    assert.isDefined(first);

    world.turns.get(FRONTEND.threadId)!.push({
      threadId: FRONTEND.threadId,
      turnId: TurnId.makeUnsafe("turn-recap-1"),
      pendingMessageId: first!.message.messageId,
      state: "interrupted",
      requestedAt: minutesAgo(2),
      completedAt: minutesAgo(1),
      assistantMessageId: null,
    });
    userStop(world, FRONTEND.threadId, "turn-recap-1", 1);
    for (let sweep = 0; sweep < 3; sweep += 1) yield* mates.evaluateOwnTasks();
    assert.lengthOf(turnStarts(world, FRONTEND.threadId), 1);
    assert.lengthOf(recapFallbacks(world), 0);
    assert.notInclude(yield* frontendContext(mates), "Finished work (");
  }).pipe(Effect.provide(makeLayer(world)));
});

it.effect("a recap turn the user stopped is looked up once, not on every sweep", () => {
  const world = makeWorld();
  return Effect.gen(function* () {
    yield* seed;
    frontendRequest(world);
    yield* submitOwnTasks([ownTask("work-a", 0, "turn-fe", "completed", 5)]);
    workerTurn(world, "work-a", "completed", 9);
    const mates = yield* MateService;
    yield* mates.evaluateOwnTasks();
    const [first] = turnStarts(world, FRONTEND.threadId);
    assert.isDefined(first);
    world.turns.get(FRONTEND.threadId)!.push({
      threadId: FRONTEND.threadId,
      turnId: TurnId.makeUnsafe("turn-recap-1"),
      pendingMessageId: first!.message.messageId,
      state: "interrupted",
      requestedAt: minutesAgo(2),
      completedAt: minutesAgo(1),
      assistantMessageId: null,
    });
    userStop(world, FRONTEND.threadId, "turn-recap-1", 1);
    const mateChatReads = () =>
      world.detailReads.filter((threadId) => threadId === FRONTEND.threadId).length;

    yield* mates.evaluateOwnTasks();
    const read = mateChatReads();
    assert.isAbove(read, 0);
    // The stopped turn is settled: later sweeps and turns do not reload the mate's whole chat.
    yield* mates.evaluateOwnTasks();
    assert.notInclude(yield* frontendContext(mates), "Finished work (");
    assert.strictEqual(mateChatReads(), read);
    // And the mate stays quiet.
    assert.lengthOf(turnStarts(world, FRONTEND.threadId), 1);
    assert.lengthOf(recapFallbacks(world), 0);
  }).pipe(Effect.provide(makeLayer(world)));
});

it.effect("a worker turn stopped by something else is looked up once, not on every sweep", () => {
  const world = makeWorld();
  return Effect.gen(function* () {
    yield* seed;
    frontendRequest(world);
    yield* submitOwnTasks([ownTask("work-a", 0, "turn-fe", "idle", 5)]);
    // Interrupted, but not by the user's Stop: no `turn.stop-requested` from the user.
    workerTurn(world, "work-a", "interrupted", 8);
    const workerChatReads = () =>
      world.detailReads.filter((threadId) => threadId === "worker-work-a").length;
    const mates = yield* MateService;
    const hub = yield* HubWorkRepository;

    yield* mates.evaluateOwnTasks();
    assert.strictEqual(workerChatReads(), 1);
    yield* mates.evaluateOwnTasks();
    yield* frontendContext(mates);
    assert.strictEqual(workerChatReads(), 1);
    // Not taken for a user's Stop.
    assert.isUndefined((yield* hub.get("work-a"))?.recapSettledAt);
  }).pipe(Effect.provide(makeLayer(world)));
});

it.effect("a Stop on a turn that was reopened after an earlier look is still found", () => {
  const world = makeWorld();
  return Effect.gen(function* () {
    yield* seed;
    frontendRequest(world);
    yield* submitOwnTasks([ownTask("work-a", 0, "turn-fe", "idle", 5)]);
    // Interrupted by something other than the user, and looked at once.
    workerTurn(world, "work-a", "interrupted", 8);
    const mates = yield* MateService;
    const hub = yield* HubWorkRepository;
    yield* mates.evaluateOwnTasks();
    assert.isUndefined((yield* hub.get("work-a"))?.recapSettledAt);

    // Live reconciliation reopens the same turn; the user then stops it, so it ends again later.
    const workerThreadId = ThreadId.makeUnsafe("worker-work-a");
    const shell = world.shells.get(workerThreadId)!;
    world.shells.set(workerThreadId, {
      ...shell,
      latestTurn: { ...shell.latestTurn!, completedAt: minutesAgo(6) },
    });
    userStop(world, workerThreadId, "turn-work-a-8", 6);
    yield* mates.evaluateOwnTasks();
    assert.isDefined((yield* hub.get("work-a"))?.recapSettledAt);
  }).pipe(Effect.provide(makeLayer(world)));
});

it.effect("a Stop pressed in the task's own chat counts too, until its worker runs again", () => {
  const world = makeWorld();
  return Effect.gen(function* () {
    yield* seed;
    frontendRequest(world);
    yield* submitOwnTasks([ownTask("work-a", 0, "turn-fe", "idle", 5)]);
    workerTurn(world, "work-a", "interrupted", 8);
    userStop(world, ThreadId.makeUnsafe("worker-work-a"), "turn-work-a-8", 6);
    const mates = yield* MateService;
    const hub = yield* HubWorkRepository;
    yield* mates.evaluateOwnTasks();
    assert.lengthOf(turnStarts(world, FRONTEND.threadId), 0);
    // Saved on the task, so later sweeps and restarts need not look at the chat again.
    assert.isDefined((yield* hub.get("work-a"))?.recapSettledAt);
    world.activities.clear();
    yield* mates.evaluateOwnTasks();
    assert.lengthOf(turnStarts(world, FRONTEND.threadId), 0);

    // The user asks the worker again and that run finishes: it is reported as usual.
    workerTurn(world, "work-a", "completed", 4);
    yield* hubSettles("work-a", "completed", 2);
    yield* mates.evaluateOwnTasks();
    assert.lengthOf(turnStarts(world, FRONTEND.threadId), 1);
  }).pipe(Effect.provide(makeLayer(world)));
});

it.live("a Stop is kept across a restart: the next server does not recap the stopped task", () => {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "synara-mates-stop-"));
  const dbPath = path.join(stateDir, "state.sqlite");
  const before = makeWorld();
  const after = makeWorld();
  return Effect.gen(function* () {
    yield* Effect.gen(function* () {
      yield* seed;
      frontendRequest(before);
      yield* submitOwnTasks([ownTask("work-a", 0, "turn-fe", "working", 8)]);
      workerTurn(before, "work-a", "running", 8);
      yield* (yield* MateService).stopAll();
    }).pipe(Effect.provide(makeLayer(before, makeSqlitePersistenceLive(dbPath))));

    // A fresh server on the same database; the interrupt landed while it was down.
    frontendRequest(after);
    workerTurn(after, "work-a", "interrupted", 8);
    yield* Effect.gen(function* () {
      yield* hubSettles("work-a", "idle", 2);
      const mates = yield* MateService;
      for (let sweep = 0; sweep < 2; sweep += 1) yield* mates.evaluateOwnTasks();
      assert.lengthOf(turnStarts(after, FRONTEND.threadId), 0);
      assert.lengthOf(recapFallbacks(after), 0);
    }).pipe(Effect.provide(makeLayer(after, makeSqlitePersistenceLive(dbPath))));
  }).pipe(
    Effect.ensuring(Effect.sync(() => fs.rmSync(stateDir, { recursive: true, force: true }))),
  );
});

it.effect("a hand-off's report calls a task the user stopped stopped, not finished", () => {
  const world = makeWorld();
  return Effect.gen(function* () {
    yield* seed;
    userTurn(world);
    yield* submitOwnTasks([
      frontendTask("work-a", 0, "working", ThreadId.makeUnsafe("worker-work-a")),
    ]);
    workerTurn(world, "work-a", "running", 8);
    const mates = yield* MateService;
    const delegation = yield* mates.delegate({
      caller: yield* mainCaller(mates),
      targetMateId: FRONTEND.projectId,
      brief: "Add multiply()",
      requestId: "frontend",
    });
    const repository = yield* MateRepository;
    const record = (yield* repository.getDelegation(delegation.id))!;
    yield* repository.saveDelegation({ ...record, taskIds: ["work-a"] });

    yield* mates.stopAll({ mateId: FRONTEND.projectId, taskId: "work-a" });
    workerTurn(world, "work-a", "interrupted", 8);
    yield* hubSettles("work-a", "idle", 2);
    putTurn(world, FRONTEND.threadId, "turn-fe", delegationMessage(delegation.id), "Stopped.");
    yield* mates.evaluateDelegations({});
    const [report] = reportsTo(world, MAIN.threadId);
    assert.isDefined(report);
    assert.include(report!.message.text, '"Task work-a": stopped by the user');
    assert.notInclude(report!.message.text, '"Task work-a": finished');
  }).pipe(Effect.provide(makeLayer(world)));
});

it.effect("starts no recap once the mate told the user, or while the request still runs", () => {
  const world = makeWorld();
  return Effect.gen(function* () {
    yield* seed;
    frontendRequest(world);
    yield* (yield* HubWorkRepository).submit({
      projectId: FRONTEND.projectId,
      requestId: "frontend-work",
      scopeKey: "frontend-source",
      fingerprint: "frontend-plan",
      records: [
        ownTask("work-a", 0, "turn-fe", "idle", 5),
        ownTask("work-b", 1, "turn-fe", "working", 6),
      ],
    });
    const mates = yield* MateService;
    // Another task for the request still runs: the mate may stay silent.
    yield* mates.evaluateOwnTasks();
    assert.lengthOf(turnStarts(world, FRONTEND.threadId), 0);
    assert.include(
      yield* mates.formatContextForTurn({ threadId: FRONTEND.threadId, messageId: "msg-next" }),
      "you may answer SILENT until they end",
    );

    // Both ended and the Hub's wake told the user: nothing is owed.
    const configs = yield* ProjectAgentRepository;
    const config = Option.getOrThrow(yield* configs.getConfig(FRONTEND.projectId));
    yield* configs.saveConfig(
      { ...config, automationId: frontendWakeId, revision: config.revision + 1 },
      config.revision,
    );
    yield* (yield* HubWorkRepository).save({
      record: { ...ownTask("work-b", 1, "turn-fe", "completed", 5), revision: 1 },
      expectedRevision: 0,
    });
    frontendWake(world, "turn-wake", 4, "Both are done: PR #12.");
    yield* mates.evaluateOwnTasks();
    assert.lengthOf(turnStarts(world, FRONTEND.threadId), 0);
    assert.notInclude(
      yield* mates.formatContextForTurn({ threadId: FRONTEND.threadId, messageId: "msg-next" }),
      "Finished work (",
    );
  }).pipe(Effect.provide(makeLayer(world)));
});

it.effect(
  "caps steps a mate starts on its own at two per request; the user's turn is never capped",
  () => {
    const world = makeWorld();
    return Effect.gen(function* () {
      yield* seed;
      frontendRequest(world);
      frontendWake(world, "turn-wake-1", 8, "Started the tests.");
      frontendWake(world, "turn-wake-2", 6, "Started the docs.");
      frontendWake(world, "turn-wake-3", 4, "");
      yield* (yield* HubWorkRepository).submit({
        projectId: FRONTEND.projectId,
        requestId: "frontend-work",
        scopeKey: "frontend-source",
        fingerprint: "frontend-plan",
        records: [
          ownTask("work-a", 0, "turn-fe", "completed", 9),
          ownTask("work-b", 1, "turn-wake-1", "completed", 7),
          ownTask("work-c", 2, "turn-wake-2", "working", 5),
        ],
      });
      const mates = yield* MateService;
      const refusal = (turnId: string) =>
        mates.selfStartRefusal({
          callerThreadId: FRONTEND.threadId,
          callerTurnId: turnId,
          sourceMessageIds: ["msg-fe"],
        });
      assert.isNull(yield* refusal("turn-fe"));
      // A replay of the second step's own turn counts only the first.
      assert.isNull(yield* refusal("turn-wake-2"));
      assert.match(
        (yield* refusal("turn-wake-3")) ?? "",
        /^You already started 2 steps on your own for this request\./u,
      );
      // A chat that is no mate's is never capped.
      assert.isNull(
        yield* mates.selfStartRefusal({
          callerThreadId: ThreadId.makeUnsafe("thread-other"),
          callerTurnId: "turn-x",
          sourceMessageIds: ["msg-fe"],
        }),
      );
    }).pipe(Effect.provide(makeLayer(world)));
  },
);

// ── Finished tasks: Synara asks to push and open the PR, then asks to merge it ──

const TASK_THREAD = ThreadId.makeUnsafe("worker-work-a");
const SHIP_CARD_ID = `mates:card:ship:${TASK_THREAD}`;
const MERGE_CARD_ID = `mates:card:merge:${TASK_THREAD}:12`;
const TASK_PR = {
  number: 12,
  title: "Task work-a",
  url: "https://github.com/o/r/pull/12",
  baseBranch: "main",
  headBranch: "fix-picker",
  state: "open" as const,
};

/** PR #12 as GitHub reports it: open, mergeable, its checks green, its head `head`. */
const prDetail = (head: string, overrides: Record<string, unknown> = {}) => ({
  projectId: FRONTEND.projectId,
  repository: "o/r",
  number: 12,
  title: "Task work-a",
  url: TASK_PR.url,
  state: "open",
  isDraft: false,
  mergeability: "mergeable",
  mergeStateStatus: "CLEAN",
  additions: 3,
  deletions: 1,
  changedFiles: 1,
  headBranch: "fix-picker",
  baseBranch: "main",
  checks: [{ name: "test", status: "success" }],
  commits: [{ oid: head }],
  mergeCapabilities: { merge: true, squash: true, rebase: false },
  ...overrides,
});

/** Frontend's own task `work-a` ended 5 minutes ago in a worktree on `fix-picker`, no PR yet. */
const finishedTask = (world: World, ageMinutes = 5) =>
  Effect.gen(function* () {
    yield* seed;
    frontendRequest(world);
    yield* (yield* HubWorkRepository).submit({
      projectId: FRONTEND.projectId,
      requestId: "frontend-work",
      scopeKey: "frontend-source",
      fingerprint: "frontend-plan",
      records: [ownTask("work-a", 0, "turn-fe", "idle", ageMinutes)],
    });
    world.shells.set(TASK_THREAD, {
      id: TASK_THREAD,
      projectId: FRONTEND.projectId,
      branch: "fix-picker",
      worktreePath: "/tmp/mates-test/worktrees/fix-picker",
      session: null,
      latestTurn: { state: "completed" },
      lastKnownPr: null,
    });
  });

/** A card Synara posted in Frontend's chat, as activities. */
const postedCards = (world: World, cardId: string) =>
  world.dispatched.flatMap((command) =>
    command.type === "thread.activity.append" &&
    command.threadId === FRONTEND.threadId &&
    (command.activity.payload as { id?: string; cardId?: string }).id === cardId
      ? [Schema.decodeUnknownSync(MateCard)(command.activity.payload)]
      : [],
  );
/** The push question and the merge question Synara posted in Frontend's chat. */
const shipCards = (world: World) => postedCards(world, SHIP_CARD_ID);
const mergeCards = (world: World) => postedCards(world, MERGE_CARD_ID);
/** The answers to one card (the merge question unless named). */
const cardAnswers = (world: World, cardId = MERGE_CARD_ID) =>
  world.dispatched.flatMap((command) =>
    command.type === "thread.activity.append" &&
    command.activity.kind === MATE_CARD_RESOLVED_ACTIVITY_KIND &&
    (command.activity.payload as { cardId?: string }).cardId === cardId
      ? [command.activity.payload as Record<string, unknown>]
      : [],
  );

/** Yes on the push question. */
const approveShip = Effect.gen(function* () {
  return yield* (yield* MateService).cardAction({
    threadId: FRONTEND.threadId,
    cardId: SHIP_CARD_ID,
    optionId: "ship",
  });
});

/** Asks, ships on Yes and lets the projection link its PR, as the engine would. */
const shipAndAsk = (world: World, head = "abc123") =>
  Effect.gen(function* () {
    yield* finishedTask(world);
    world.github.detail = prDetail(head);
    yield* (yield* MateService).shipFinishedTasks();
    yield* approveShip;
    world.shells.set(TASK_THREAD, { ...world.shells.get(TASK_THREAD)!, lastKnownPr: TASK_PR });
  });

it.effect(
  "SynMate requests a PR on the existing worker, including after the automatic window",
  () => {
    const world = makeWorld();
    return Effect.gen(function* () {
      yield* finishedTask(world, 90);
      userTurn(world);
      world.messages.get(MAIN.threadId)![0]!.text = "Creami tu la PR della task work-a";
      const mates = yield* MateService;
      yield* mates.shipFinishedTasks();
      assert.lengthOf(shipCards(world), 0);
      const tool = makeMateTools({ mates }).find(
        (entry) => entry.definition.name === "synara_mate_request_pr",
      )!;
      const context = {
        callerThreadId: MAIN.threadId,
        callerTurnId: "turn-user",
        assertCallerTurnActive: () => Effect.void,
      } as unknown as ToolContext;
      const request = tool.handler({ threadId: TASK_THREAD }, context);
      const replies = yield* Effect.all([request, request], { concurrency: 2 });
      for (const reply of replies) {
        assert.isUndefined(reply.isError);
        const content = reply.content[0];
        assert.ok(content?.type === "text");
        assert.deepStrictEqual(JSON.parse(content.text), {
          status: "awaiting-approval",
          mateName: "Frontend",
          branch: "fix-picker",
        });
      }
      assert.lengthOf(shipCards(world), 1);
      assert.lengthOf(world.github.stackedActions, 0);
      world.github.detail = prDetail("abc123");
      yield* approveShip;
      world.shells.set(TASK_THREAD, { ...world.shells.get(TASK_THREAD)!, lastKnownPr: TASK_PR });
      const linked = yield* mates.requestTaskPr({
        assertActive: () => Effect.void,
        caller: yield* mainCaller(mates),
        threadId: TASK_THREAD,
      });
      assert.deepStrictEqual(linked, { status: "linked", url: TASK_PR.url, state: "open" });
      assert.lengthOf(world.github.stackedActions, 1);
      assert.lengthOf(
        world.dispatched.filter((command) => command.type === "thread.turn.start"),
        0,
      );
      const work = yield* HubWorkRepository;
      assert.lengthOf(yield* work.list(FRONTEND.projectId), 1);
      assert.lengthOf(yield* work.list(MAIN.projectId), 0);
    }).pipe(Effect.provide(makeLayer(world)));
  },
);

it.effect("only a later human request can ask again after Not now", () => {
  const world = makeWorld();
  return Effect.gen(function* () {
    yield* finishedTask(world);
    userTurn(world);
    const mates = yield* MateService;
    const caller = yield* mainCaller(mates);
    yield* mates.shipFinishedTasks();
    yield* mates.requestTaskPr({ assertActive: () => Effect.void, caller, threadId: TASK_THREAD });
    assert.lengthOf(shipCards(world), 1);
    yield* mates.cardAction({
      threadId: FRONTEND.threadId,
      cardId: SHIP_CARD_ID,
      optionId: "not-now",
    });
    const retry = yield* Effect.flip(
      mates.requestTaskPr({ assertActive: () => Effect.void, caller, threadId: TASK_THREAD }),
    );
    assert.strictEqual(retry.code, "conflict");
    const again = {
      ...caller,
      turnId: "later",
      sourceMessages: [
        {
          ...caller.sourceMessages[0]!,
          messageId: MessageId.makeUnsafe("later"),
          createdAt: new Date(Date.now() + 1000).toISOString(),
        },
      ],
    };
    yield* mates.requestTaskPr({
      assertActive: () => Effect.void,
      caller: again,
      threadId: TASK_THREAD,
    });
    yield* mates.requestTaskPr({
      assertActive: () => Effect.void,
      caller: again,
      threadId: TASK_THREAD,
    });
    assert.lengthOf(postedCards(world, `${SHIP_CARD_ID}:2`), 1);
    assert.lengthOf(world.github.stackedActions, 0);
  }).pipe(Effect.provide(makeLayer(world)));
});

it.effect("PR requests respect origin, chat control, project scope and live task readiness", () => {
  const world = makeWorld();
  return Effect.gen(function* () {
    yield* finishedTask(world);
    userTurn(world);
    const mates = yield* MateService;
    const main = yield* mainCaller(mates);
    const refused = (caller = main, threadId = TASK_THREAD) =>
      Effect.flip(mates.requestTaskPr({ assertActive: () => Effect.void, caller, threadId }));
    assert.strictEqual((yield* refused({ ...main, humanRooted: false })).code, "forbidden");
    assert.strictEqual((yield* refused({ ...main, sourceMessages: [] })).code, "forbidden");
    assert.strictEqual((yield* refused(main, MAIN.threadId)).code, "not-found");
    const scoped = { ...main, mate: { ...main.mate, scope: { projects: [], paths: [] } } };
    assert.strictEqual((yield* refused(scoped)).code, "forbidden");
    yield* mates.updateSettings({ controlWithoutAsking: false });
    assert.strictEqual((yield* refused()).code, "forbidden");
    const owner = (yield* mates.resolveCaller({ threadId: FRONTEND.threadId, turnId: "turn-fe" }))!;
    const shell = world.shells.get(TASK_THREAD)!;
    for (const state of ["running", "interrupted", "failed"]) {
      world.shells.set(TASK_THREAD, { ...shell, latestTurn: { state } });
      assert.strictEqual((yield* refused(owner)).code, "conflict");
    }
    world.shells.set(TASK_THREAD, shell);
    world.github.status = { ...world.github.status, isDefaultBranch: true };
    assert.match((yield* refused(owner)).message, /default branch/u);
    world.github.status = {
      ...world.github.status,
      isDefaultBranch: false,
      hasWorkingTreeChanges: true,
    };
    assert.match((yield* refused(owner)).message, /uncommitted changes/u);
    assert.lengthOf(shipCards(world), 0);
    assert.lengthOf(world.github.stackedActions, 0);
    world.github.status = { ...world.github.status, hasWorkingTreeChanges: false };
    const stopped = yield* Effect.flip(
      mates.requestTaskPr({
        assertActive: () => Effect.fail(new Error("Cancelled")),
        caller: owner,
        threadId: TASK_THREAD,
      }),
    );
    assert.strictEqual(stopped.code, "forbidden");
    assert.lengthOf(shipCards(world), 0);
    yield* mates.requestTaskPr({
      assertActive: () => Effect.void,
      caller: owner,
      threadId: TASK_THREAD,
    });
    assert.lengthOf(shipCards(world), 1);
  }).pipe(Effect.provide(makeLayer(world)));
});

it.effect("asks before pushing a finished task and pushes nothing without a Yes", () => {
  const world = makeWorld();
  return Effect.gen(function* () {
    yield* finishedTask(world);
    world.projects.set(FRONTEND.projectId, {
      id: FRONTEND.projectId,
      title: "synara",
      workspaceRoot: "/work/synara",
      kind: "project",
    });
    const mates = yield* MateService;
    yield* mates.shipFinishedTasks();
    yield* mates.shipFinishedTasks();
    assert.lengthOf(world.github.stackedActions, 0);
    assert.lengthOf(mergeCards(world), 0);
    const cards = shipCards(world);
    assert.lengthOf(cards, 1);
    assert.strictEqual(cards[0]!.kind, "ship-pr");
    assert.strictEqual(cards[0]!.title, "Open a pull request for fix-picker in synara?");
    assert.deepStrictEqual(
      cards[0]!.options.map((option) => [option.id, option.label]),
      [
        ["ship", "Yes now"],
        ["not-now", "Not now"],
      ],
    );
    assert.deepStrictEqual(cards[0]!.task, {
      id: "work-a",
      threadId: TASK_THREAD,
      branch: "fix-picker",
      projectName: "synara",
    });
    // The card asks: the mate is told not to ask again in text.
    assert.include(
      yield* mates.formatContextForTurn({ threadId: FRONTEND.threadId, messageId: "msg-next" }),
      `no PR (${SHIP_CARD_WAITING_NOTE})`,
    );

    // Not now pushes nothing, and later sweeps do not ask again.
    const result = yield* mates.cardAction({
      threadId: FRONTEND.threadId,
      cardId: SHIP_CARD_ID,
      optionId: "not-now",
    });
    assert.isUndefined(result.outcome);
    yield* mates.shipFinishedTasks();
    assert.lengthOf(world.github.stackedActions, 0);
    assert.lengthOf(shipCards(world), 1);
    assert.include(
      yield* mates.formatContextForTurn({ threadId: FRONTEND.threadId, messageId: "msg-next" }),
      "no PR (the user chose not to push it yet)",
    );
  }).pipe(Effect.provide(makeLayer(world)));
});

it.effect("Yes on the push question refuses a worktree that changed and leaves it open", () => {
  const world = makeWorld();
  return Effect.gen(function* () {
    yield* finishedTask(world);
    const mates = yield* MateService;
    yield* mates.shipFinishedTasks();
    world.github.status = { ...world.github.status, hasWorkingTreeChanges: true };
    const refused = yield* Effect.flip(approveShip);
    assert.strictEqual(refused.code, "conflict");
    assert.match(refused.message, /uncommitted changes/u);
    assert.lengthOf(world.github.stackedActions, 0);
    assert.lengthOf(cardAnswers(world, SHIP_CARD_ID), 0);
    // Fixed, the same card can be answered again.
    world.github.status = { ...world.github.status, hasWorkingTreeChanges: false };
    world.github.detail = prDetail("abc123");
    yield* approveShip;
    assert.lengthOf(world.github.stackedActions, 1);
  }).pipe(Effect.provide(makeLayer(world)));
});

it.effect("a worktree git cannot read is skipped without stopping the sweep", () => {
  const world = makeWorld();
  return Effect.gen(function* () {
    yield* finishedTask(world);
    world.github.statusFails = true;
    const mates = yield* MateService;
    yield* mates.shipFinishedTasks();
    assert.lengthOf(shipCards(world), 0);
    assert.include(
      yield* mates.formatContextForTurn({ threadId: FRONTEND.threadId, messageId: "msg-next" }),
      "no PR (reading the worktree failed",
    );
  }).pipe(Effect.provide(makeLayer(world)));
});

it.effect("Yes on the push question names why there is nothing to push", () => {
  const world = makeWorld();
  return Effect.gen(function* () {
    yield* finishedTask(world);
    yield* (yield* MateService).shipFinishedTasks();
    world.github.status = { ...world.github.status, aheadCount: 0 };
    const refused = yield* Effect.flip(approveShip);
    assert.strictEqual(refused.message, "Synara did not push it: no commits ahead of the base.");
    assert.lengthOf(world.github.stackedActions, 0);
  }).pipe(Effect.provide(makeLayer(world)));
});

it.effect("pushes a finished task and opens its PR once on Yes, then asks to merge it once", () => {
  const world = makeWorld();
  return Effect.gen(function* () {
    yield* shipAndAsk(world);
    const mates = yield* MateService;
    assert.lengthOf(world.github.stackedActions, 1);
    const [action] = world.github.stackedActions;
    assert.strictEqual(action!.action, "create_pr");
    assert.strictEqual(action!.cwd, "/tmp/mates-test/worktrees/fix-picker");
    assert.strictEqual(action!.threadId, TASK_THREAD);
    assert.strictEqual(action!.prTitle, "Task work-a");
    assert.match(
      String(action!.prBody),
      /^Did work-a\.\n\nOpened by Synara when Frontend's task finished\.$/u,
    );
    const links = world.dispatched.filter((command) => command.type === "thread.pull-request.link");
    assert.lengthOf(links, 1);
    assert.strictEqual(links[0]!.threadId, TASK_THREAD);

    const [card] = mergeCards(world);
    assert.strictEqual(card!.kind, "merge-pr");
    assert.strictEqual(card!.title, "Merge PR #12 into main?");
    assert.deepStrictEqual(
      card!.options.map((option) => option.label),
      ["Yes, merge", "Not now"],
    );
    assert.strictEqual(card!.pullRequest?.headSha, "abc123");
    assert.strictEqual(card!.pullRequest?.threadId, TASK_THREAD);

    // The recap and the mate's context name the PR now.
    assert.include(
      yield* mates.formatContextForTurn({ threadId: FRONTEND.threadId, messageId: "msg-next" }),
      "PR #12 open",
    );

    // Later sweeps neither push again nor ask again, and the push question is answered.
    yield* mates.shipFinishedTasks();
    yield* mates.shipFinishedTasks();
    assert.lengthOf(world.github.stackedActions, 1);
    assert.lengthOf(mergeCards(world), 1);
    assert.lengthOf(shipCards(world), 1);
    const again = yield* Effect.flip(approveShip);
    assert.strictEqual(again.code, "conflict");
    assert.lengthOf(world.github.stackedActions, 1);
  }).pipe(Effect.provide(makeLayer(world)));
});

it.effect("links a draft PR after shipping without asking to merge it", () => {
  const world = makeWorld();
  return Effect.gen(function* () {
    yield* finishedTask(world);
    world.github.stackedActionPrIsDraft = true;
    world.github.detail = prDetail("abc123");
    yield* (yield* MateService).shipFinishedTasks();
    yield* approveShip;

    const links = world.dispatched.filter((command) => command.type === "thread.pull-request.link");
    assert.lengthOf(links, 1);
    assert.deepInclude(links[0]!.pullRequest, { number: 12, state: "open", isDraft: true });
    assert.lengthOf(mergeCards(world), 0);
  }).pipe(Effect.provide(makeLayer(world)));
});

it.effect(
  "waits for GitHub to report that a linked PR is open and ready before asking to merge",
  () => {
    const world = makeWorld();
    return Effect.gen(function* () {
      yield* finishedTask(world);
      const mates = yield* MateService;

      world.github.detail = prDetail("abc123", { isDraft: true });
      yield* mates.shipFinishedTasks();
      yield* approveShip;
      assert.lengthOf(mergeCards(world), 0);

      world.shells.set(TASK_THREAD, { ...world.shells.get(TASK_THREAD)!, lastKnownPr: TASK_PR });
      world.github.detail = prDetail("abc123", { state: "closed" });
      yield* mates.shipFinishedTasks();
      assert.lengthOf(mergeCards(world), 0);

      world.github.detail = prDetail("abc123");
      yield* mates.shipFinishedTasks();
      assert.lengthOf(mergeCards(world), 1);
    }).pipe(Effect.provide(makeLayer(world)));
  },
);

it.effect("never pushes the default branch or a dirty worktree, and tells the mate why", () => {
  const world = makeWorld();
  return Effect.gen(function* () {
    yield* finishedTask(world);
    const mates = yield* MateService;
    world.github.status = { ...world.github.status, hasWorkingTreeChanges: true };
    yield* mates.shipFinishedTasks();
    assert.lengthOf(world.github.stackedActions, 0);
    assert.lengthOf(shipCards(world), 0);
    assert.lengthOf(mergeCards(world), 0);
    assert.include(
      yield* mates.formatContextForTurn({ threadId: FRONTEND.threadId, messageId: "msg-next" }),
      "no PR (the worktree has uncommitted changes, so Synara did not push it); branch fix-picker",
    );
    // Tried once per task: a later sweep does not try again.
    world.github.status = { ...world.github.status, hasWorkingTreeChanges: false };
    yield* mates.shipFinishedTasks();
    assert.lengthOf(world.github.stackedActions, 0);
  }).pipe(Effect.provide(makeLayer(world)));
});

it.effect("ships through a remote not named origin", () => {
  const world = makeWorld();
  return Effect.gen(function* () {
    yield* finishedTask(world);
    world.github.status = { ...world.github.status, hasOriginRemote: false };
    world.github.remotes = ["upstream"];
    world.github.detail = prDetail("abc123");
    yield* (yield* MateService).shipFinishedTasks();
    yield* approveShip;
    assert.lengthOf(world.github.stackedActions, 1);
  }).pipe(Effect.provide(makeLayer(world)));
});

it.effect("skips a worktree with no remote at all", () => {
  const world = makeWorld();
  return Effect.gen(function* () {
    yield* finishedTask(world);
    world.github.status = { ...world.github.status, hasOriginRemote: false };
    world.github.remotes = [];
    yield* (yield* MateService).shipFinishedTasks();
    assert.lengthOf(world.github.stackedActions, 0);
    assert.lengthOf(shipCards(world), 0);
  }).pipe(Effect.provide(makeLayer(world)));
});

it.effect("never pushes a task's default branch", () => {
  const world = makeWorld();
  return Effect.gen(function* () {
    yield* finishedTask(world);
    world.github.status = { ...world.github.status, isDefaultBranch: true };
    yield* (yield* MateService).shipFinishedTasks();
    assert.lengthOf(world.github.stackedActions, 0);
    assert.lengthOf(shipCards(world), 0);
  }).pipe(Effect.provide(makeLayer(world)));
});

it.effect(
  "never publishes a task the user stopped, even with its commits in a clean worktree",
  () => {
    const world = makeWorld();
    return Effect.gen(function* () {
      yield* finishedTask(world);
      world.shells.set(TASK_THREAD, {
        ...world.shells.get(TASK_THREAD)!,
        latestTurn: { state: "interrupted" },
      });
      yield* (yield* MateService).shipFinishedTasks();
      assert.lengthOf(world.github.stackedActions, 0);
      assert.lengthOf(shipCards(world), 0);
      assert.lengthOf(mergeCards(world), 0);
    }).pipe(Effect.provide(makeLayer(world)));
  },
);

it.effect("Yes with the merge proof off merges the head the card asked about", () => {
  const world = makeWorld();
  return Effect.gen(function* () {
    yield* shipAndAsk(world);
    const mates = yield* MateService;
    const result = yield* mates.cardAction({
      threadId: FRONTEND.threadId,
      cardId: MERGE_CARD_ID,
      optionId: "merge",
    });
    assert.deepStrictEqual(result.outcome, { kind: "merged" });
    assert.lengthOf(world.github.prActions, 1);
    assert.deepInclude(world.github.prActions[0], {
      repository: "o/r",
      number: 12,
      action: "merge",
      mergeMethod: "squash",
    });
    assert.deepInclude(cardAnswers(world)[0], {
      cardId: MERGE_CARD_ID,
      optionId: "merge",
      outcome: { kind: "merged" },
    });
    // Answered once: a second Yes is refused.
    const again = yield* Effect.flip(
      mates.cardAction({ threadId: FRONTEND.threadId, cardId: MERGE_CARD_ID, optionId: "merge" }),
    );
    assert.strictEqual(again.code, "conflict");
    assert.lengthOf(world.github.prActions, 1);
  }).pipe(Effect.provide(makeLayer(world)));
});

it.effect("Yes refuses a pull request that moved since the question, or cannot merge", () => {
  const world = makeWorld();
  return Effect.gen(function* () {
    yield* shipAndAsk(world);
    world.github.detail = prDetail("def456");
    const result = yield* (yield* MateService).cardAction({
      threadId: FRONTEND.threadId,
      cardId: MERGE_CARD_ID,
      optionId: "merge",
    });
    assert.strictEqual(result.outcome?.kind, "refused");
    assert.match(result.outcome?.message ?? "", /changed since this question/u);
    assert.lengthOf(world.github.prActions, 0);
    assert.strictEqual(
      (cardAnswers(world)[0]?.outcome as { kind?: string } | undefined)?.kind,
      "refused",
    );
  }).pipe(Effect.provide(makeLayer(world)));
});

it.effect("Yes refuses a conflicting pull request", () => {
  const world = makeWorld();
  return Effect.gen(function* () {
    yield* shipAndAsk(world);
    world.github.detail = prDetail("abc123", { mergeability: "conflicting" });
    const result = yield* (yield* MateService).cardAction({
      threadId: FRONTEND.threadId,
      cardId: MERGE_CARD_ID,
      optionId: "merge",
    });
    assert.deepStrictEqual(result.outcome, { kind: "refused", message: "It conflicts with main." });
    assert.lengthOf(world.github.prActions, 0);
  }).pipe(Effect.provide(makeLayer(world)));
});

it.effect("Yes with the merge proof on keeps its rule: no merge until the proof is green", () => {
  const world = makeWorld();
  return Effect.gen(function* () {
    yield* shipAndAsk(world);
    const mates = yield* MateService;
    yield* mates.updateSettings({ mergeProofEnabled: true });
    world.github.detail = prDetail("abc123", { checks: [{ name: "test", status: "pending" }] });
    const pending = yield* mates.cardAction({
      threadId: FRONTEND.threadId,
      cardId: MERGE_CARD_ID,
      optionId: "merge",
    });
    assert.deepStrictEqual(pending.outcome, {
      kind: "refused",
      message: "The proof is not green; Merge stays off.",
    });
    assert.isAbove(world.github.diffs, 0);
    assert.lengthOf(world.github.prActions, 0);
  }).pipe(Effect.provide(makeLayer(world)));
});

it.effect("Yes with the merge proof on refuses a task relinked to another pull request", () => {
  const world = makeWorld();
  return Effect.gen(function* () {
    yield* shipAndAsk(world);
    const mates = yield* MateService;
    yield* mates.updateSettings({ mergeProofEnabled: true });
    // PR #12 closed and #13 opened for the same branch and head.
    world.shells.set(TASK_THREAD, {
      ...world.shells.get(TASK_THREAD)!,
      lastKnownPr: { ...TASK_PR, number: 13, url: "https://github.com/o/r/pull/13" },
    });
    world.github.detail = prDetail("abc123", { number: 13, url: "https://github.com/o/r/pull/13" });
    const result = yield* mates.cardAction({
      threadId: FRONTEND.threadId,
      cardId: MERGE_CARD_ID,
      optionId: "merge",
    });
    assert.deepStrictEqual(result.outcome, {
      kind: "refused",
      message: "The task's pull request is now #13, not #12. Look at it first.",
    });
    assert.lengthOf(world.github.prActions, 0);
  }).pipe(Effect.provide(makeLayer(world)));
});

it.effect(
  "Yes with the merge proof on refuses a pull request retargeted since the question",
  () => {
    const world = makeWorld();
    return Effect.gen(function* () {
      yield* shipAndAsk(world);
      const mates = yield* MateService;
      yield* mates.updateSettings({ mergeProofEnabled: true });
      world.github.detail = prDetail("abc123", { baseBranch: "release" });
      const result = yield* mates.cardAction({
        threadId: FRONTEND.threadId,
        cardId: MERGE_CARD_ID,
        optionId: "merge",
      });
      assert.deepStrictEqual(result.outcome, {
        kind: "refused",
        message: "The pull request now targets release, not main. Look at it first.",
      });
      assert.lengthOf(world.github.prActions, 0);
    }).pipe(Effect.provide(makeLayer(world)));
  },
);

it.effect("Yes with the merge proof on merges a green proof of the same head", () => {
  const world = makeWorld();
  return Effect.gen(function* () {
    yield* shipAndAsk(world);
    const mates = yield* MateService;
    yield* mates.updateSettings({ mergeProofEnabled: true });
    const result = yield* mates.cardAction({
      threadId: FRONTEND.threadId,
      cardId: MERGE_CARD_ID,
      optionId: "merge",
    });
    assert.deepStrictEqual(result.outcome, { kind: "merged" });
    assert.lengthOf(world.github.prActions, 1);
  }).pipe(Effect.provide(makeLayer(world)));
});

it.effect("Not now on a merge question only dismisses it", () => {
  const world = makeWorld();
  return Effect.gen(function* () {
    yield* shipAndAsk(world);
    const result = yield* (yield* MateService).cardAction({
      threadId: FRONTEND.threadId,
      cardId: MERGE_CARD_ID,
      optionId: "not-now",
    });
    assert.isUndefined(result.outcome);
    assert.lengthOf(world.github.prActions, 0);
    assert.deepInclude(cardAnswers(world)[0], { cardId: MERGE_CARD_ID, optionId: "not-now" });
    assert.notProperty(cardAnswers(world)[0], "outcome");
  }).pipe(Effect.provide(makeLayer(world)));
});

it.effect("an own-task recap id authorizes only the user message its tasks answer", () => {
  const world = makeWorld();
  return Effect.gen(function* () {
    yield* seed;
    frontendRequest(world);
    yield* (yield* HubWorkRepository).submit({
      projectId: FRONTEND.projectId,
      requestId: "frontend-work",
      scopeKey: "frontend-source",
      fingerprint: "frontend-plan",
      records: [ownTask("work-a", 0, "turn-fe", "idle", 5)],
    });
    const mates = yield* MateService;
    const sources = yield* mates.delegatedSources("mates:report:own:msg-fe:0123456789abcdef:1");
    assert.deepStrictEqual(
      sources?.map((source) => [source.threadId, source.messageId, source.text]),
      [[FRONTEND.threadId, "msg-fe", "Fix the picker so it keeps the provider"]],
    );
    // A recap id that names no task's user message, or none at all, stands for nobody.
    assert.isNull(yield* mates.delegatedSources("mates:report:own:msg-other:0123456789abcdef:0"));
    assert.isNull(yield* mates.delegatedSources("mates:report:own:-:0123456789abcdef:0"));
    assert.isNull(yield* mates.delegatedSources("mates:report:own:msg-fe"));
  }).pipe(Effect.provide(makeLayer(world)));
});

// ── Direct hand-offs ("do" mode) and owner routing ──────────────────

/** Gives `fixture` these projects in its scope (its Hub links them); repositories unless named. */
const giveProjects = (
  world: World,
  fixture: Fixture,
  projects: ReadonlyArray<{ readonly id: string; readonly title: string; readonly repo?: boolean }>,
  options: { readonly scopeNamesThem?: boolean } = {},
) =>
  Effect.gen(function* () {
    const configs = yield* ProjectAgentRepository;
    for (const project of projects) {
      const workspaceRoot = `/work/${project.title}`;
      world.projects.set(project.id, {
        id: ProjectId.makeUnsafe(project.id),
        title: project.title,
        workspaceRoot,
        kind: "project",
      });
      if (project.repo !== false) world.repos.add(workspaceRoot);
      yield* configs.linkProject({
        projectId: fixture.projectId,
        linkedProjectId: ProjectId.makeUnsafe(project.id),
        createdAt: now,
      });
    }
    if (options.scopeNamesThem) {
      const mates = yield* MateRepository;
      const profile = (yield* mates.getProfile(fixture.projectId))!;
      yield* mates.upsertProfile({
        ...profile,
        scope: {
          projects: projects.map((project) => ProjectId.makeUnsafe(project.id)),
          paths: [],
        },
      });
    }
  });

const frontendItems = Effect.gen(function* () {
  return yield* (yield* HubWorkRepository).list(FRONTEND.projectId);
});

it.effect("reports only local metadata and active workers for the exact linked workspace", () => {
  const world = makeWorld();
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "synara-mate-workspace-"));
  const workspaceRoot = fs.realpathSync(directory);
  const projectId = ProjectId.makeUnsafe("proj-app");
  return Effect.gen(function* () {
    yield* seed;
    userTurn(world);
    yield* giveProjects(world, MAIN, [{ id: projectId, title: "App" }], { scopeNamesThem: true });
    world.projects.set(projectId, { id: projectId, title: "App", kind: "project", workspaceRoot });
    world.repos.add(workspaceRoot);
    world.workspaceBranches.set(workspaceRoot, {
      branch: "fix-picker",
      upstreamRef: "upstream/fix-picker",
    });
    world.github.status.hasWorkingTreeChanges = true;
    world.github.remotes = ["upstream"];
    yield* submitOwnTasks([
      { ...ownTask("work-active", 0, "turn-fe", "working", 5), targetProjectId: projectId },
      { ...ownTask("work-done", 1, "turn-fe", "completed", 5), targetProjectId: projectId },
      {
        ...ownTask("work-elsewhere", 2, "turn-fe", "waiting", 5),
        targetProjectId: ProjectId.makeUnsafe("elsewhere"),
      },
    ]);
    const mates = yield* MateService;
    const caller = yield* mainCaller(mates);
    assert.deepStrictEqual(yield* mates.workspaceForCaller({ caller, projectId }), {
      projectId,
      workspaceRoot,
      isRepo: true,
      branch: "fix-picker",
      dirty: true,
      upstream: "upstream/fix-picker",
      hasRemote: true,
      activeWorkerCount: 1,
    });
    assert.deepStrictEqual(
      world.workspaceGitCalls.map(({ args, cwd }) => [args, cwd]),
      [
        [
          [
            "--no-optional-locks",
            "-c",
            "core.fsmonitor=false",
            "status",
            "--porcelain",
            "-z",
            "--",
            ".",
          ],
          workspaceRoot,
        ],
        [["remote"], workspaceRoot],
      ],
    );

    const configs = yield* ProjectAgentRepository;
    yield* configs.unlinkProject({ projectId: MAIN.projectId, linkedProjectId: projectId });
    const unlinked = yield* mates.workspaceForCaller({ caller, projectId }).pipe(Effect.flip);
    assert.strictEqual(unlinked.code, "forbidden");
    assert.lengthOf(world.workspaceGitCalls, 2);
  }).pipe(
    Effect.ensuring(Effect.sync(() => fs.rmSync(directory, { recursive: true, force: true }))),
    Effect.provide(makeLayer(world)),
  );
});

it.effect("refuses an exact workspace ID outside the live Mate scope even when linked", () => {
  const world = makeWorld();
  return Effect.gen(function* () {
    yield* seed;
    userTurn(world);
    yield* giveProjects(world, MAIN, [{ id: "proj-extra", title: "Extra" }]);
    const mates = yield* MateService;
    const caller = yield* mainCaller(mates);
    const repository = yield* MateRepository;
    const profile = (yield* repository.getProfile(MAIN.projectId))!;
    yield* repository.upsertProfile({ ...profile, scope: { projects: [], paths: [] } });
    const result = yield* mates
      .workspaceForCaller({ caller, projectId: ProjectId.makeUnsafe("proj-extra") })
      .pipe(Effect.flip);
    assert.strictEqual(result.code, "forbidden");
    assert.lengthOf(world.workspaceGitCalls, 0);
  }).pipe(Effect.provide(makeLayer(world)));
});

it.effect(
  "a hand-off is a message: the target's turn starts on it and the target starts the work",
  () => {
    const world = makeWorld();
    return Effect.gen(function* () {
      yield* seed;
      userTurn(world);
      yield* giveProjects(world, FRONTEND, [{ id: "proj-app", title: "app" }]);
      yield* giveProjects(world, QA, [{ id: "proj-qa", title: "qa-repo" }]);
      const mates = yield* MateService;
      const caller = yield* mainCaller(mates);

      const sent = yield* mates.delegate({
        caller,
        targetMateId: FRONTEND.projectId,
        brief: "Add multiply() and its tests",
        requestId: "multiply",
        projectId: ProjectId.makeUnsafe("proj-app"),
        baseRef: "feature-x",
      });
      assert.strictEqual(sent.state, "sent");
      // Synara starts no task itself: the target's turn reads the brief and decides.
      assert.strictEqual(turnStarts(world, FRONTEND.threadId).length, 1);
      assert.strictEqual((yield* frontendItems).length, 0);
      // The brief names the project and branch the asker gave.
      assert.strictEqual(
        sent.brief,
        "Add multiply() and its tests\n\nProject: app. Start from branch feature-x.",
      );

      // QA asks before starting: its Start card decides, and nothing starts yet.
      const waiting = yield* mates.delegate({
        caller,
        targetMateId: QA.projectId,
        brief: "Check the release",
        requestId: "qa",
      });
      assert.strictEqual(waiting.state, "awaiting-start");
      assert.strictEqual(turnStarts(world, QA.threadId).length, 0);
      assert.strictEqual((yield* (yield* HubWorkRepository).list(QA.projectId)).length, 0);
    }).pipe(Effect.provide(makeLayer(world)));
  },
);

it.effect(
  "a hand-off's result is the mate's wake reply alone once it covers the ended task",
  () => {
    const world = makeWorld();
    return Effect.gen(function* () {
      yield* seed;
      userTurn(world);
      const mates = yield* MateService;
      const caller = yield* mainCaller(mates);
      const delegation = yield* mates.delegate({
        caller,
        targetMateId: FRONTEND.projectId,
        brief: "Fix add() in math.js",
        requestId: "fix-add",
      });
      // Frontend's turn on the message starts a task and says it is queued.
      const askedAt = minutesAgo(0);
      world.messages.get(FRONTEND.threadId)!.push({
        id: MessageId.makeUnsafe("reply-queued"),
        role: "assistant",
        text: "The fix is queued as a task.",
        turnId: TurnId.makeUnsafe("turn-frontend"),
        streaming: false,
        createdAt: askedAt,
        updatedAt: askedAt,
      });
      world.turns.get(FRONTEND.threadId)!.push({
        threadId: FRONTEND.threadId,
        turnId: TurnId.makeUnsafe("turn-frontend"),
        pendingMessageId: MessageId.makeUnsafe(delegationMessage(delegation.id)),
        state: "completed",
        requestedAt: askedAt,
        completedAt: askedAt,
        assistantMessageId: MessageId.makeUnsafe("reply-queued"),
      });
      const endedAt = minutesAgo(0);
      yield* (yield* HubWorkRepository).submit({
        projectId: FRONTEND.projectId,
        requestId: "frontend-work",
        scopeKey: "frontend-source",
        fingerprint: "frontend-plan",
        records: [
          {
            ...frontendTask("work-add", 0, "completed", ThreadId.makeUnsafe("worker-work-add")),
            delegationTurnId: TurnId.makeUnsafe("turn-frontend"),
            resultSummary: "Fixed add(); committed 708e39a.",
            createdAt: askedAt,
            updatedAt: endedAt,
          },
        ],
      });
      // The Hub's wake after the task ended tells what it did.
      frontendWake(world, "turn-wake", 0, "add() now returns a + b; committed 708e39a.");
      yield* mates.evaluateDelegations({});
      yield* mates.evaluateDelegations({});

      const settled = yield* (yield* MateRepository).getDelegation(delegation.id);
      assert.strictEqual(settled?.state, "completed");
      assert.strictEqual(settled?.resultSummary, "add() now returns a + b; committed 708e39a.");
      const reports = reportsTo(world, MAIN.threadId);
      assert.strictEqual(reports.length, 1);
      // The asker still sees the task itself, once.
      assert.include(reports[0]!.message.text, 'Task "Task work-add": completed');
      assert.notInclude(reports[0]!.message.text, "The fix is queued as a task.");
    }).pipe(Effect.provide(makeLayer(world)));
  },
);

it.effect("a hand-off without a mateId goes to the mate that owns the project", () => {
  const world = makeWorld();
  return Effect.gen(function* () {
    yield* seed;
    userTurn(world);
    yield* giveProjects(world, FRONTEND, [{ id: "proj-app", title: "app" }], {
      scopeNamesThem: true,
    });
    const mates = yield* MateService;
    const caller = yield* mainCaller(mates);
    const routed = yield* mates.delegate({
      caller,
      targetMateId: null,
      brief: "Fix the picker",
      requestId: "picker",
      projectId: ProjectId.makeUnsafe("proj-app"),
    });
    assert.strictEqual(routed.toMateId, FRONTEND.projectId);
    assert.strictEqual(routed.brief, "Fix the picker\n\nProject: app.");
    assert.strictEqual(turnStarts(world, FRONTEND.threadId).length, 1);

    // Nobody owns proj-free (QA's "all" scope fits everywhere alike): SynMate keeps it.
    world.projects.set("proj-free", {
      id: ProjectId.makeUnsafe("proj-free"),
      title: "free",
      workspaceRoot: "/work/free",
      kind: "project",
    });
    const unowned = yield* mates
      .delegate({
        caller,
        targetMateId: null,
        brief: "Fix it",
        requestId: "free",
        projectId: ProjectId.makeUnsafe("proj-free"),
      })
      .pipe(Effect.flip);
    assert.strictEqual(unowned.message, "No mate owns this work. Do it yourself, or pass mateId.");
    // Another mate's unowned work goes to SynMate, which routes it on.
    frontendRequest(world);
    const frontendCaller = (yield* mates.resolveCaller({
      threadId: FRONTEND.threadId,
      turnId: "turn-fe",
    }))!;
    const toMain = yield* mates.delegate({
      caller: frontendCaller,
      targetMateId: null,
      brief: "Fix it",
      requestId: "free",
      projectId: ProjectId.makeUnsafe("proj-free"),
    });
    assert.strictEqual(toMain.toMateId, MAIN.projectId);
    assert.strictEqual(toMain.brief, "Fix it\n\nProject: free.");
    const missing = yield* mates
      .delegate({ caller, targetMateId: null, brief: "Fix it", requestId: "none" })
      .pipe(Effect.flip);
    assert.match(missing.message, /^Pass mateId, or projectId/u);
  }).pipe(Effect.provide(makeLayer(world)));
});

it.effect("SynMate's roster marks owners, and its own task in an owned project gets a hint", () => {
  const world = makeWorld();
  return Effect.gen(function* () {
    yield* seed;
    yield* giveProjects(world, FRONTEND, [{ id: "proj-app", title: "app" }], {
      scopeNamesThem: true,
    });
    const mates = yield* MateService;
    const context = yield* mates.formatContextForTurn({
      threadId: MAIN.threadId,
      messageId: "msg-user",
    });
    assert.match(context, /- mate-frontend · Frontend · Frontend · app · owns app/u);
    // Other mates do not route by owner.
    const frontendContext = yield* mates.formatContextForTurn({
      threadId: FRONTEND.threadId,
      messageId: "msg-x",
    });
    assert.notMatch(frontendContext, /owns app/u);

    assert.strictEqual(
      yield* mates.ownerNote({
        callerThreadId: MAIN.threadId,
        projectIds: [ProjectId.makeUnsafe("proj-app")],
      }),
      "Frontend owns app. Consider that specialist for independent work. Do not duplicate the task you just started.",
    );
    assert.isNull(
      yield* mates.ownerNote({
        callerThreadId: MAIN.threadId,
        projectIds: [ProjectId.makeUnsafe("proj-other")],
      }),
    );
    assert.isNull(
      yield* mates.ownerNote({
        callerThreadId: FRONTEND.threadId,
        projectIds: [ProjectId.makeUnsafe("proj-app")],
      }),
    );
  }).pipe(Effect.provide(makeLayer(world)));
});

it.effect("a message the user wrote into a check-in makes the turn act for the user", () => {
  const world = makeWorld();
  return Effect.gen(function* () {
    yield* seed;
    const wakeAt = "2026-10-02T18:10:00.000Z";
    world.messages.get(MAIN.threadId)!.push({
      id: MessageId.makeUnsafe("automation:run-1:message"),
      role: "user",
      text: "Automation: Watch this hub",
      attachments: [],
      dispatchOrigin: "automation",
      turnId: null,
      streaming: false,
      createdAt: wakeAt,
      updatedAt: wakeAt,
    });
    world.turns.get(MAIN.threadId)!.push({
      threadId: MAIN.threadId,
      turnId: TurnId.makeUnsafe("turn-wake"),
      pendingMessageId: MessageId.makeUnsafe("automation:run-1:message"),
      state: "running",
      requestedAt: wakeAt,
      completedAt: null,
      assistantMessageId: null,
    });
    const mates = yield* MateService;
    const wake = (yield* mates.resolveCaller({ threadId: MAIN.threadId, turnId: "turn-wake" }))!;
    assert.strictEqual(wake.humanRooted, false);
    assert.lengthOf(wake.sourceMessages, 0);

    // The user writes while the wake runs: the message joins the turn instead of starting one.
    const steerAt = "2026-10-02T18:10:20.000Z";
    world.messages.get(MAIN.threadId)!.push({
      id: MessageId.makeUnsafe("msg-steer"),
      role: "user",
      text: "Great, now hand the tests to Frontend",
      attachments: [],
      dispatchOrigin: "user",
      startsNewTurn: false,
      turnId: null,
      streaming: false,
      createdAt: steerAt,
      updatedAt: steerAt,
    });
    const steered = (yield* mates.resolveCaller({
      threadId: MAIN.threadId,
      turnId: "turn-wake",
    }))!;
    assert.strictEqual(steered.humanRooted, true);
    assert.deepStrictEqual(
      steered.sourceMessages.map((source) => source.messageId),
      ["msg-steer"],
    );
  }).pipe(Effect.provide(makeLayer(world)));
});

// ── Memory: shared project notes, global memory, background capture ──

/** Writes a Hub's MEMORY.md as the remember path would leave it. */
const writeMemoryIndex = (projectId: ProjectId, content: string) =>
  Effect.gen(function* () {
    yield* (yield* ProjectAgentRepository).writeDocument({
      revision: {
        id: `rev-${projectId}-memory` as never,
        projectId,
        logicalPath: "memory/MEMORY.md" as never,
        revision: 1,
        content,
        contentHash: `hash-${projectId}`,
        authorKind: "system",
        authorThreadId: null,
        sources: [],
        createdAt: now,
      },
      expectedRevision: null,
    });
  });

/** A task of `fixture`'s Hub that runs in a repository project. */
const repoTask = (
  fixture: Fixture,
  id: string,
  state: HubWorkRecord["state"],
  targetProjectId: string,
  updatedAt: string,
): HubWorkRecord => ({
  ...frontendTask(id, 0, state, ThreadId.makeUnsafe(`worker-${id}`)),
  projectId: fixture.projectId,
  sourceThreadId: fixture.threadId,
  targetProjectId: ProjectId.makeUnsafe(targetProjectId),
  requestId: `${id}-work`,
  scopeKey: `${id}-scope`,
  fingerprint: `${id}-plan`,
  resultSummary: state === "completed" ? `Did ${id}.` : null,
  updatedAt,
});

it.effect("gives a mate the shared project notes of every mate and SynMate's memory", () => {
  const world = makeWorld();
  return Effect.gen(function* () {
    yield* seed;
    const recent = new Date(Date.now() - 60 * 60_000).toISOString();
    world.projects.set("repo-web", {
      id: ProjectId.makeUnsafe("repo-web"),
      title: "web",
      workspaceRoot: "/repos/web",
      kind: "project",
    });
    yield* (yield* HubWorkRepository).submit({
      projectId: QA.projectId,
      requestId: "qa-run-work",
      scopeKey: "qa-run-scope",
      fingerprint: "qa-run-plan",
      records: [repoTask(QA, "qa-run", "working", "repo-web", recent)],
    });
    yield* (yield* HubWorkRepository).submit({
      projectId: FRONTEND.projectId,
      requestId: "fe-done-work",
      scopeKey: "fe-done-scope",
      fingerprint: "fe-done-plan",
      records: [repoTask(FRONTEND, "fe-done", "completed", "repo-web", recent)],
    });
    world.shells.set("worker-qa-run", { id: "worker-qa-run", branch: "qa/flaky", session: null });
    world.shells.set("worker-fe-done", {
      id: "worker-fe-done",
      branch: "fe/login",
      session: null,
      lastKnownPr: { number: 41, state: "merged", url: "https://github.com/o/r/pull/41" },
    });
    yield* writeMemoryIndex(
      MAIN.projectId,
      "# Memory\n\n- [Release day](memory/2026-11-02-release-day.md) — Releases go out on Tuesdays.\n",
    );
    const mates = yield* MateService;

    const context = yield* mates.formatContextForTurn({
      threadId: FRONTEND.threadId,
      messageId: "msg-next",
    });
    assert.include(
      context,
      "Project notes (Synara's record of work by every mate in your projects",
    );
    assert.include(
      context,
      '- web (projectId: repo-web):\n  - Working: "Task qa-run" · QA · branch qa/flaky [thread://worker-qa-run]',
    );
    assert.include(
      context,
      'Merged "Task fe-done" · Frontend (you) · PR #41 merged · branch fe/login · Did fe-done. [thread://worker-fe-done]',
    );
    assert.include(context, "Global memory (SynMate's memory");
    assert.include(context, "Release day: Releases go out on Tuesdays.");
    assert.include(context, `synara_project_remember {projectId: "${FRONTEND.projectId}"`);

    // SynMate reads its own memory in its Hub packet, not as global memory.
    const mainContext = yield* mates.formatContextForTurn({
      threadId: MAIN.threadId,
      messageId: "msg-main",
    });
    assert.notInclude(mainContext, "Global memory");
    assert.include(mainContext, "Task qa-run");
  }).pipe(Effect.provide(makeLayer(world)));
});

const userMessage = (id: string, text: string, msAgo: number) => {
  const at = new Date(Date.now() - msAgo).toISOString();
  return {
    id: MessageId.makeUnsafe(id),
    role: "user",
    text,
    attachments: [],
    turnId: null,
    streaming: false,
    createdAt: at,
    updatedAt: at,
  };
};

it.effect("saves what the user stated once the chat is quiet, each message reviewed once", () => {
  const world = makeWorld();
  return Effect.gen(function* () {
    yield* seed;
    yield* writeMemoryIndex(MAIN.projectId, "# Memory\n");
    const chat = world.messages.get(MAIN.threadId)!;
    chat.push(
      userMessage("u1", "Please look at the flaky test.", 5 * 60_000),
      userMessage("u2", "From now on we always release on Tuesdays.", 4 * 60_000),
      userMessage("u3", "Thanks!", 3 * 60_000),
    );
    world.memoryAnswer.current = [
      {
        title: "Release day",
        note: "Releases go out on Tuesdays.",
        quote: "we always release on Tuesdays",
      },
      { title: "Invented", note: "The user loves tabs.", quote: "I love tabs" },
    ];
    const mates = yield* MateService;

    yield* mates.captureMemory();
    assert.strictEqual(world.memoryReviews.length, 1);
    assert.deepStrictEqual(world.memoryReviews[0]!.messages, [
      "Please look at the flaky test.",
      "From now on we always release on Tuesdays.",
      "Thanks!",
    ]);
    assert.strictEqual(world.memoryReviews[0]!.memoryIndex, "# Memory\n");
    // Only the note that quotes the user is saved, through the Hub's remember path, as the chat.
    assert.strictEqual(world.remembered.length, 1);
    const [saved] = world.remembered;
    assert.deepInclude(saved!.input as object, {
      projectId: MAIN.projectId,
      title: "Release day",
      note: 'Releases go out on Tuesdays.\n\nIn the user\'s words: "we always release on Tuesdays"',
    });
    assert.match((saved!.input as { requestId: string }).requestId, /^mates-capture:mate-main:/u);
    assert.deepStrictEqual(saved!.principal, {
      kind: "coordinator",
      threadId: MAIN.threadId,
      projectId: MAIN.projectId,
    });
    const cursor = yield* (yield* MateRepository).getMemoryCaptureCursor(MAIN.projectId);
    assert.strictEqual(cursor?.messageId, "u3");

    // Reviewed messages are never sent again; two new ones are not enough yet.
    yield* mates.captureMemory();
    chat.push(userMessage("u4", "ok", 3 * 60_000), userMessage("u5", "go", 3 * 60_000));
    yield* mates.captureMemory();
    assert.strictEqual(world.memoryReviews.length, 1);

    // Six new messages are reviewed at once, even mid-conversation.
    chat.push(
      userMessage("u6", "one", 1_000),
      userMessage("u7", "two", 1_000),
      userMessage("u8", "three", 0),
      userMessage("u9", "four", 0),
    );
    world.memoryAnswer.current = [];
    yield* mates.captureMemory();
    assert.strictEqual(world.memoryReviews.length, 2);
    assert.deepStrictEqual(world.memoryReviews[1]!.messages, [
      "ok",
      "go",
      "one",
      "two",
      "three",
      "four",
    ]);
    assert.strictEqual(world.remembered.length, 1);
  }).pipe(Effect.provide(makeLayer(world)));
});

it.effect("waits for a quiet chat and respects the Hub's capture and memory switches", () => {
  const world = makeWorld();
  return Effect.gen(function* () {
    yield* seed;
    const configs = yield* ProjectAgentRepository;
    for (const [fixture, change] of [
      [FRONTEND, { captureEnabled: false }],
      [QA, { autoMemoryEnabled: false }],
    ] as const) {
      const config = yield* configs.getConfig(fixture.projectId);
      yield* configs.saveConfig({ ...Option.getOrThrow(config), ...change, revision: 2 }, 1);
      world.messages
        .get(fixture.threadId)!
        .push(
          userMessage(`${fixture.name}-1`, "We use pnpm here.", 10 * 60_000),
          userMessage(`${fixture.name}-2`, "Keep answers short.", 10 * 60_000),
          userMessage(`${fixture.name}-3`, "Never touch main.", 10 * 60_000),
        );
    }
    // SynMate's chat had a reply a moment ago: not quiet yet.
    world.messages
      .get(MAIN.threadId)!
      .push(
        userMessage("m1", "We use pnpm here.", 10 * 60_000),
        userMessage("m2", "Keep answers short.", 10 * 60_000),
        userMessage("m3", "Never touch main.", 10 * 60_000),
        { ...userMessage("m4", "Noted.", 30_000), role: "assistant" },
      );
    const mates = yield* MateService;

    yield* mates.captureMemory();
    assert.strictEqual(world.memoryReviews.length, 0);
    assert.isNull(yield* (yield* MateRepository).getMemoryCaptureCursor(FRONTEND.projectId));
  }).pipe(Effect.provide(makeLayer(world)));
});

it.effect("offers one linked root as data, and never guesses between two repositories", () => {
  const world = makeWorld();
  return Effect.gen(function* () {
    yield* seed;
    const mates = yield* MateService;
    yield* giveProjects(world, MAIN, [{ id: "repo-a", title: "Atlas One" }]);
    const context = () =>
      mates.formatContextForTurn({ threadId: MAIN.threadId, messageId: "msg-user" });
    assert.include(yield* context(), '"workspaceRoot":"/work/Atlas One"');
    yield* giveProjects(world, MAIN, [{ id: "repo-b", title: "Atlas Two" }]);
    assert.notInclude(yield* context(), "Linked repository (");
  }).pipe(Effect.provide(makeLayer(world)));
});

it.effect(
  "a denied final tool after progress gets one factual answer, without another model turn",
  () => {
    const world = makeWorld();
    return Effect.gen(function* () {
      yield* seed;
      userTurn(world);
      const mates = yield* MateService;
      const threadId = MAIN.threadId;
      const turnId = TurnId.makeUnsafe("turn-user");
      const deniedAt = "2026-11-05T10:00:05.000Z";
      const shell = world.shells.get(threadId)!;
      putTurn(world, threadId, turnId, "msg-user", "Starting the task.");
      world.shells.set(threadId, {
        ...shell,
        latestTurn: { turnId, state: "completed", pendingMessageId: "msg-user" },
      });
      world.activities.set(threadId, [
        {
          kind: "approval.resolved",
          turnId,
          createdAt: deniedAt,
          payload: { decision: "decline" },
        },
        { kind: "tool.completed", turnId, createdAt: deniedAt, payload: { status: "failed" } },
      ]);
      const refusal = { threadId, requestId: "req", declinedTurnId: turnId };
      yield* mates.noteApprovalResolved(refusal);
      const completed = world.shells.get(threadId)!;
      world.shells.set(threadId, { ...completed, session: { activeTurnId: turnId } });
      yield* mates.refreshThread(threadId);
      assert.isFalse(world.messages.get(threadId)!.some((m) => m.id === "mates:denied:turn-user"));
      world.shells.set(threadId, completed);
      yield* mates.refreshThread(threadId);
      assert.isTrue(world.messages.get(threadId)!.some((m) => m.id === "mates:denied:turn-user"));
      yield* mates.noteApprovalResolved(refusal);
      yield* mates.evaluateOwnTasks();
      const imported = world.messages
        .get(threadId)!
        .filter((m) => m.id === "mates:denied:turn-user");
      assert.lengthOf(imported, 1);
      assert.include(String(imported[0]!.text), "did not run");
      assert.lengthOf(turnStarts(world, threadId), 0);
    }).pipe(Effect.provide(makeLayer(world)));
  },
);

it.effect("keeps a provider's own explanation after a denial and skips that turn in memory", () => {
  const world = makeWorld();
  return Effect.gen(function* () {
    yield* seed;
    const mates = yield* MateService;
    const threadId = MAIN.threadId;
    const turnId = TurnId.makeUnsafe("denied");
    world.messages
      .get(threadId)!
      .push(
        { ...userMessage("m1", "Ricorda che preferisco i test prima del codice", 500_000), turnId },
        { ...userMessage("answer", "Permission declined", 420_000), role: "assistant", turnId },
      );
    world.shells.set(threadId, {
      ...world.shells.get(threadId),
      latestTurn: { turnId, state: "completed", pendingMessageId: "m1" },
    });
    const at = new Date(Date.now() - 450_000).toISOString();
    world.activities.set(threadId, [
      { kind: "approval.resolved", turnId, createdAt: at, payload: { decision: "decline" } },
      { kind: "tool.completed", turnId, createdAt: at, payload: { status: "failed" } },
    ]);
    yield* mates.noteApprovalResolved({ threadId, requestId: "r1", declinedTurnId: turnId });
    yield* mates.evaluateOwnTasks();
    assert.lengthOf(world.messages.get(threadId)!, 2);
    yield* mates.captureMemory();
    assert.lengthOf(world.memoryReviews, 0);
    world.messages
      .get(threadId)!
      .push(
        userMessage("private", "password: sample-only", 310_000),
        userMessage("m2", "Ricorda che mi piacciono i report brevi", 300_000),
      );
    yield* mates.captureMemory();
    assert.lengthOf(world.memoryReviews, 1);
    assert.deepStrictEqual(world.memoryReviews[0]!.messages, [
      "Ricorda che mi piacciono i report brevi",
    ]);
  }).pipe(Effect.provide(makeLayer(world)));
});
