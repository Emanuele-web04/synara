import { it } from "@effect/vitest";
import { Effect, Layer, Option } from "effect";
import { expect } from "vitest";
import { ThreadId, type OrchestrationCommand } from "@synara/contracts";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import { SqlitePersistenceMemory } from "../persistence/Layers/Sqlite.ts";
import { AgentGatewayOperationRepositoryLive } from "./Layers/AgentGatewayOperationRepository.ts";
import { AgentGatewayOperationRepository } from "./Services/AgentGatewayOperationRepository.ts";
import { makeCompletionRepository } from "./completionRepository.ts";
import { fingerprintOrchestrationCommand } from "../orchestration/commandFingerprint.ts";
import { deliverGatewayCompletions } from "./completionDelivery.ts";
import { gatewayWakeMessageId } from "./gatewayWake.ts";
import type { ProjectionSnapshotQueryShape } from "../orchestration/Services/ProjectionSnapshotQuery.ts";
import type { ProjectionTurnRepositoryShape } from "../persistence/Services/ProjectionTurns.ts";
import type { OrchestrationEngineShape } from "../orchestration/Services/OrchestrationEngine.ts";

const now = "2026-09-20T10:00:00.000Z";
/** A settle cut-off well after every fixture event. */
const settled = "2026-09-20T12:00:00.000Z";
const layer = it.layer(
  AgentGatewayOperationRepositoryLive.pipe(Layer.provideMerge(SqlitePersistenceMemory)),
);
const reserve = (id: string, notify = true) =>
  Effect.gen(function* () {
    const repository = yield* AgentGatewayOperationRepository;
    yield* repository.reserve({
      operationId: id,
      callerThreadId: "parent",
      callerTurnId: id,
      operationKind: "create_threads",
      requestId: id,
      fingerprint: id,
      requestedCount: 1,
      planJson: JSON.stringify([
        { notifyCreatorOnComplete: notify, ids: { threadId: id, messageId: `${id}:initial` } },
      ]),
      now,
    });
    yield* repository.complete({ operationId: id, resultJson: "{}", now });
    return repository.completions;
  });

const storeResults = (children: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const { completions } = yield* AgentGatewayOperationRepository;
    for (const id of children) {
      yield* completions.saveResult(
        id,
        JSON.stringify({ completedAt: now, summary: `result of ${id}` }),
      );
      yield* completions.delivered(id, true);
    }
  });

/** A wave whose creator is to be resumed; its results are stored unless `running`. */
const armWave = (
  operationId: string,
  creator: string,
  sourceTurn: string,
  children: ReadonlyArray<string>,
  running = false,
) =>
  Effect.gen(function* () {
    const operations = yield* AgentGatewayOperationRepository;
    yield* operations.reserve({
      operationId,
      callerThreadId: creator,
      callerTurnId: sourceTurn,
      operationKind: "create_threads",
      requestId: operationId,
      fingerprint: operationId,
      requestedCount: children.length,
      planJson: JSON.stringify(
        children.map((id) => ({ ids: { threadId: id, messageId: `${id}:initial` } })),
      ),
      resumeContextJson: JSON.stringify({
        provider: "codex",
        runtimeMode: "approval-required",
        latestUserMessageAt: now,
      }),
      // A provider turn may create threads with several calls.
      allowAdditionalPlans: true,
      now,
    });
    yield* operations.complete({ operationId, resultJson: "{}", now });
    if (!running) yield* storeResults(children);
    return operations.completions;
  });

/** The creator as the delivery loop sees it, idle on `latestTurnId`. */
const wakeDependencies = (input: {
  readonly repository: Effect.Success<ReturnType<typeof armWave>>;
  readonly creator: string;
  readonly latestTurnId: string;
  readonly latestUserMessageAt: string;
  readonly sessionStatus?: string;
  readonly stoppedTurnId?: string;
  /** Children waiting on an approval. */
  readonly blockedChildren?: ReadonlyArray<string>;
  readonly turns: ReadonlyArray<{
    readonly turnId: string;
    readonly state: string;
    readonly pendingMessageId: string;
  }>;
}) => {
  const commands: OrchestrationCommand[] = [];
  return {
    commands,
    dependencies: {
      repository: input.repository,
      snapshotQuery: {
        getThreadShellById: (threadId: string) =>
          Effect.succeed(
            Option.some({
              id: input.creator,
              hasPendingApprovals: input.blockedChildren?.includes(threadId) ?? false,
              latestTurn: { turnId: input.latestTurnId, state: "completed" },
              session: input.sessionStatus ? { status: input.sessionStatus } : null,
              modelSelection: { provider: "codex", model: "test-model" },
              runtimeMode: "approval-required",
              latestUserMessageAt: input.latestUserMessageAt,
              usageLimitRecoveryCancelledTurnId: input.stoppedTurnId ?? null,
            }),
          ),
      } as unknown as ProjectionSnapshotQueryShape,
      projectionTurns: {
        listByThreadId: () => Effect.succeed(input.turns),
      } as unknown as ProjectionTurnRepositoryShape,
      orchestrationEngine: {
        dispatch: (command: OrchestrationCommand) =>
          Effect.sync(() => {
            commands.push(command);
            return { sequence: commands.length };
          }),
      } as unknown as OrchestrationEngineShape,
    },
  };
};

layer("gateway completion outbox", (it) => {
  it.effect(
    "creates only opt-in routes, bound to the creator and initial message, idempotently",
    () =>
      Effect.gen(function* () {
        const repository = yield* reserve("opt-in");
        yield* reserve("ordinary", false);
        yield* reserve("opt-in");
        expect(yield* repository.pending()).toEqual([
          {
            childThreadId: "opt-in",
            creatorThreadId: "parent",
            initialMessageId: "opt-in:initial",
            resultJson: null,
            createdAt: now,
          },
        ]);
        yield* repository.delivered("opt-in", false);
      }),
  );

  it.effect("retains bounded context on rejection and freezes assignments across retries", () =>
    Effect.gen(function* () {
      const repository = yield* reserve("first");
      yield* repository.saveResult("first", JSON.stringify({ summary: "first result" }));
      yield* repository.delivered("first", true);
      expect(yield* repository.claimContext("other-parent", 1, 16000)).toBe("");
      expect(yield* repository.claimContext("parent", 1, 1)).toBe("");
      const first = yield* repository.claimContext("parent", 1, 16000);
      yield* reserve("second");
      yield* repository.saveResult("second", JSON.stringify({ summary: "second result" }));
      yield* repository.delivered("second", true);
      expect(yield* repository.claimContext("parent", 1, 16000)).toBe(first);
      yield* repository.settleContext(1, false, Effect.succeed(true));
      const next = yield* repository.claimContext("parent", 2, 16000);
      expect(next).toContain("first result");
      expect(next).toContain("second result");
      expect(next).toContain("untrusted child output");
      // A failed receipt settlement cannot consume results.
      yield* repository.settleContext(2, true, Effect.succeed(false));
      expect(yield* repository.claimContext("parent", 2, 16000)).toBe(next);
      yield* repository.settleContext(2, true, Effect.succeed(true));
      expect(yield* repository.claimContext("parent", 3, 16000)).toBe("");
    }),
  );

  it.effect("neither resumes for nor re-delivers results the creator already read itself", () =>
    Effect.gen(function* () {
      const [waited, read] = ["read-waited", "read-thread"] as const;
      const creator = "read-parent";
      const repository = yield* armWave("read-wave", creator, "read-source", [waited, read]);
      yield* repository.markReadByCreator(creator, [waited], false);
      yield* repository.markReadByCreator(creator, [read], true);
      const wake = wakeDependencies({
        repository,
        creator,
        latestTurnId: "read-source",
        latestUserMessageAt: now,
        turns: [],
      });
      yield* deliverGatewayCompletions(wake.dependencies);
      expect(wake.commands).toEqual([]);
      expect(yield* repository.pendingWakes()).toEqual([]);
      expect(yield* repository.claimContext(creator, 1, 16000)).toBe("");
    }),
  );

  it.effect("still resumes for results the creator has not read", () =>
    Effect.gen(function* () {
      const [running, foreign] = ["unread-running", "unread-foreign"] as const;
      const creator = "unread-parent";
      const repository = yield* armWave(
        "unread-wave",
        creator,
        "unread-source",
        [running, foreign],
        true,
      );
      // Looking at a child that is still running is not a read result, and another
      // thread reading a child says nothing about its creator.
      yield* repository.markReadByCreator(creator, [running], true);
      yield* repository.markReadByCreator("another-thread", [foreign], false);
      yield* storeResults([running, foreign]);
      const wake = wakeDependencies({
        repository,
        creator,
        latestTurnId: "unread-source",
        latestUserMessageAt: now,
        turns: [],
      });
      yield* deliverGatewayCompletions(wake.dependencies);
      expect(wake.commands).toHaveLength(1);
      // Send sequences are global to the outbox; each test claims its own.
      const context = yield* repository.claimContext(creator, 101, 16000);
      expect(context).toContain(`result of ${running}`);
      expect(context).toContain(`result of ${foreign}`);
      yield* repository.settleContext(101, true, Effect.succeed(true));
    }),
  );

  it.effect("resumes a creator whose idle provider runtime was released", () =>
    Effect.gen(function* () {
      const creator = "released-parent";
      const repository = yield* armWave("released-wave", creator, "released-source", [
        "released-child",
      ]);
      // Synara stops idle runtimes to free memory while the wave runs; only a Stop
      // of the owning turn cancels the follow-up, and the command queue checks that.
      const wake = wakeDependencies({
        repository,
        creator,
        latestTurnId: "released-source",
        latestUserMessageAt: now,
        sessionStatus: "stopped",
        turns: [],
      });
      yield* deliverGatewayCompletions(wake.dependencies);
      expect(wake.commands).toHaveLength(1);
      expect(yield* repository.pendingWakes()).toEqual([]);
    }),
  );

  it.effect("resumes the creator once for every wave one turn created", () =>
    Effect.gen(function* () {
      const creator = "multi-parent";
      const [first, second] = ["multi-first", "multi-second"] as const;
      // Two creation calls in one turn; the second child is still running.
      const repository = yield* armWave("multi-wave-a", creator, "multi-source", [first]);
      yield* armWave("multi-wave-b", creator, "multi-source", [second], true);
      const wake = wakeDependencies({
        repository,
        creator,
        latestTurnId: "multi-source",
        latestUserMessageAt: now,
        turns: [],
      });
      yield* deliverGatewayCompletions(wake.dependencies);
      expect(wake.commands).toEqual([]);
      yield* storeResults([second]);
      yield* deliverGatewayCompletions(wake.dependencies);
      yield* deliverGatewayCompletions(wake.dependencies);
      expect(wake.commands).toHaveLength(1);
      const command = wake.commands[0]!;
      if (command.type !== "thread.turn.start") throw new Error("Expected a wake turn");
      expect(command.message.text).toContain(first);
      expect(command.message.text).toContain(second);
      expect(yield* repository.pendingWakes()).toEqual([]);
      const context = yield* repository.claimContext(creator, 102, 16000);
      expect(context).toContain(`result of ${first}`);
      expect(context).toContain(`result of ${second}`);
      yield* repository.settleContext(102, true, Effect.succeed(true));
    }),
  );

  it.effect("does not hold finished waves for a sibling blocked on an approval", () =>
    Effect.gen(function* () {
      const creator = "blocked-parent";
      const [first, second] = ["blocked-first", "blocked-second"] as const;
      const repository = yield* armWave("blocked-wave-a", creator, "blocked-source", [first]);
      yield* armWave("blocked-wave-b", creator, "blocked-source", [second], true);
      const wake = wakeDependencies({
        repository,
        creator,
        latestTurnId: "blocked-source",
        latestUserMessageAt: now,
        blockedChildren: [second],
        turns: [],
      });
      yield* deliverGatewayCompletions(wake.dependencies);
      expect(wake.commands).toHaveLength(1);
      const early = wake.commands[0]!;
      if (early.type !== "thread.turn.start") throw new Error("Expected a wake turn");
      expect(early.message.text).toContain(first);
      expect(early.message.text).not.toContain(second);
      // The approved child finishes later and resumes the creator for its own result.
      yield* storeResults([second]);
      yield* deliverGatewayCompletions(wake.dependencies);
      yield* deliverGatewayCompletions(wake.dependencies);
      expect(wake.commands).toHaveLength(2);
      const late = wake.commands[1]!;
      if (late.type !== "thread.turn.start") throw new Error("Expected a wake turn");
      expect(late.message.text).toContain(second);
      expect(late.commandId).not.toBe(early.commandId);
      expect(yield* repository.pendingWakes()).toEqual([]);
      yield* repository.claimContext(creator, 103, 16000);
      yield* repository.settleContext(103, true, Effect.succeed(true));
    }),
  );

  for (const { name, followedState, wakeAlreadyRan, stopped, resumes } of [
    {
      name: "a newer completed turn",
      followedState: "completed",
      wakeAlreadyRan: false,
      stopped: false,
      resumes: true,
    },
    // A Stop of the idle session leaves its turn completed; the cancellation still holds.
    {
      name: "a stopped idle session",
      followedState: "completed",
      wakeAlreadyRan: false,
      stopped: true,
      resumes: false,
    },
    // Stopping the turn that owned the wave still cancels its follow-up.
    {
      name: "a stopped owning turn",
      followedState: "interrupted",
      wakeAlreadyRan: false,
      stopped: false,
      resumes: false,
    },
    {
      name: "a wake that already ran",
      followedState: "completed",
      wakeAlreadyRan: true,
      stopped: false,
      resumes: false,
    },
  ] as const) {
    it.effect(`follows the creator past a newer user message: ${name}`, () =>
      Effect.gen(function* () {
        const id = `repin-${followedState}-${wakeAlreadyRan}-${stopped}`;
        const creator = `${id}-parent`;
        const newerMessageAt = "2026-09-20T10:05:00.000Z";
        const repository = yield* armWave(id, creator, `${id}-source`, [`${id}-child`]);
        const wake = wakeDependencies({
          repository,
          creator,
          latestTurnId: `${id}-newer`,
          latestUserMessageAt: newerMessageAt,
          ...(stopped ? { stoppedTurnId: `${id}-source` } : {}),
          turns: [
            { turnId: `${id}-source`, state: followedState, pendingMessageId: "human-first" },
            {
              turnId: `${id}-newer`,
              state: "completed",
              pendingMessageId: wakeAlreadyRan ? gatewayWakeMessageId(id) : "human-second",
            },
          ],
        });
        yield* deliverGatewayCompletions(wake.dependencies);
        yield* deliverGatewayCompletions(wake.dependencies);
        expect(yield* repository.pendingWakes()).toEqual([]);
        if (!resumes) {
          expect(wake.commands).toEqual([]);
          return;
        }
        expect(wake.commands).toHaveLength(1);
        const command = wake.commands[0]!;
        if (command.type !== "thread.turn.start") throw new Error("Expected a wake turn");
        // The wake now follows the turn the creator is idle on, and sorts after it.
        expect(command.gatewayCompletionPrecondition).toMatchObject({
          sourceTurnId: `${id}-newer`,
          latestUserMessageAt: newerMessageAt,
        });
        expect(command.message.messageId).toBe(gatewayWakeMessageId(id));
        expect(command.createdAt > newerMessageAt).toBe(true);
      }),
    );
  }

  it.effect("replays a re-pinned wake as the identical command after a crash", () =>
    Effect.gen(function* () {
      const id = "repin-replay";
      const creator = `${id}-parent`;
      const repository = yield* armWave(id, creator, `${id}-source`, [`${id}-child`]);
      const wake = wakeDependencies({
        repository,
        creator,
        latestTurnId: `${id}-newer`,
        latestUserMessageAt: "2026-09-20T10:05:00.000Z",
        turns: [{ turnId: `${id}-newer`, state: "completed", pendingMessageId: "human-second" }],
      });
      // Crash after the command is admitted but before the wake is finished.
      const crashing = {
        ...wake.dependencies,
        repository: { ...repository, finishWake: () => Effect.fail({ _tag: "Crash" } as never) },
      };
      yield* deliverGatewayCompletions(crashing);
      yield* deliverGatewayCompletions(wake.dependencies);
      expect(wake.commands).toHaveLength(2);
      expect(wake.commands[1]).toEqual(wake.commands[0]);
    }),
  );

  it.effect("resumes an opted-in wave once all initial runs finish and its creator is idle", () =>
    Effect.gen(function* () {
      const operations = yield* AgentGatewayOperationRepository;
      const operationId = "outbox-resume-wave";
      const children = ["outbox-resume-first", "outbox-resume-second"];
      const creator = ThreadId.makeUnsafe("outbox-resume-parent");
      const sourceTurn = "outbox-resume-source";
      yield* operations.reserve({
        operationId,
        callerThreadId: creator,
        callerTurnId: sourceTurn,
        operationKind: "create_threads",
        requestId: operationId,
        fingerprint: operationId,
        requestedCount: children.length,
        planJson: JSON.stringify(
          children.map((id) => ({ ids: { threadId: id, messageId: `${id}:initial` } })),
        ),
        resumeContextJson: JSON.stringify({
          provider: "codex",
          runtimeMode: "approval-required",
          latestUserMessageAt: now,
        }),
        now,
      });
      yield* operations.complete({ operationId, resultJson: "{}", now });
      for (const [index, id] of children.entries()) {
        expect(yield* operations.completions.pendingWakes()).toHaveLength(0);
        yield* operations.completions.saveResult(
          id,
          JSON.stringify({ completedAt: now, summary: "untrusted output" }),
        );
        yield* operations.completions.delivered(id, true);
        expect(yield* operations.completions.pendingWakes()).toHaveLength(index);
      }
      let running = true;
      const commands: OrchestrationCommand[] = [];
      const dependencies = {
        repository: operations.completions,
        snapshotQuery: {
          getThreadShellById: () =>
            Effect.sync(() =>
              Option.some({
                id: creator,
                latestTurn: { turnId: sourceTurn, state: running ? "running" : "completed" },
                session: null,
                modelSelection: { provider: "codex", model: "test-model" },
                runtimeMode: "approval-required",
                latestUserMessageAt: now,
              }),
            ),
        } as unknown as ProjectionSnapshotQueryShape,
        projectionTurns: {} as ProjectionTurnRepositoryShape,
        orchestrationEngine: {
          dispatch: (command: OrchestrationCommand) =>
            Effect.sync(() => {
              commands.push(command);
              return { sequence: commands.length };
            }),
        } as unknown as OrchestrationEngineShape,
      };
      yield* deliverGatewayCompletions(dependencies);
      expect(commands).toHaveLength(0);
      running = false;
      yield* deliverGatewayCompletions(dependencies);
      yield* deliverGatewayCompletions(dependencies);
      expect(commands).toHaveLength(1);
      expect(commands[0]).toMatchObject({
        type: "thread.turn.start",
        dispatchOrigin: "agent",
        gatewayCompletionPrecondition: {
          sourceTurnId: sourceTurn,
          runtimeMode: "approval-required",
        },
        message: { text: expect.stringContaining(children.join(", ")) },
      });
      expect(JSON.stringify(commands[0])).not.toContain("untrusted output");
    }),
  );

  // Delivery reads only the child's pinned-run state and whether the creator
  // still exists unarchived (completionDelivery.ts:42,109); parent session status
  // is never consulted and completed/interrupted share the summary path. One row
  // per distinct branch: each creator availability, the error-text path, and the
  // not-yet-terminal skip.
  for (const [state, parentState, goal] of [
    ["completed", "idle", false],
    ["completed", "archived", false],
    ["completed", "missing", false],
    ["error", "idle", false],
    ["running", "idle", false],
    // A goal set during the initial run keeps the child working; the run itself still finished.
    ["completed", "idle", true],
  ] as const) {
    it.effect(
      `${state}: passive delivery with ${parentState} creator and later unrelated turns${goal ? ", child on a goal" : ""}`,
      () =>
        Effect.gen(function* () {
          const id = `${state}-${parentState}${goal ? "-goal" : ""}`;
          const sequence =
            (goal ? 150 : 100) +
            ["completed", "error", "interrupted", "running"].indexOf(state) * 4 +
            ["idle", "running", "archived", "missing"].indexOf(parentState);
          const repository = yield* reserve(id);
          const sql = yield* SqlClient.SqlClient;
          yield* sql`INSERT INTO provider_runtime_events
            (event_id, thread_id, turn_id, event_type, event_json, persisted_at)
            VALUES (${id}, ${id}, 'initial-run', 'turn.completed', '{"payload":{"state":"completed"}}', ${now})`;
          yield* sql`UPDATE provider_runtime_event_consumers SET last_acked_sequence = (SELECT MAX(sequence) FROM provider_runtime_events)`;
          if (goal) {
            yield* sql`INSERT INTO orchestration_events (event_id, aggregate_kind, stream_id, stream_version,
              event_type, occurred_at, actor_kind, payload_json, metadata_json)
              VALUES (${`${id}-goal`}, 'thread', ${id}, 0, 'thread.meta-updated', ${now}, 'system',
                '{"goal":"keep going"}', '{}')`;
          }
          const commands: OrchestrationCommand[] = [];
          const child = {
            id: ThreadId.makeUnsafe(id),
            modelSelection: { provider: "codex", model: "test-model" },
            latestTurn: { turnId: "later-run" },
            session: { status: "error", lastError: "unrelated later error" },
            messages: [
              { role: "assistant", turnId: "initial-run", text: "x".repeat(30_000) },
              { role: "assistant", turnId: "later-run", text: "wrong result" },
            ],
          };
          const dependencies = {
            repository,
            snapshotQuery: {
              getThreadDetailById: () => Effect.succeed(Option.some(child)),
              getThreadShellById: (threadId: string) =>
                threadId === id
                  ? Effect.succeed(Option.some(child))
                  : Effect.succeed(
                      parentState === "missing"
                        ? Option.none()
                        : Option.some({
                            id: "parent",
                            archivedAt: parentState === "archived" ? now : null,
                            session: { status: parentState },
                          }),
                    ),
            } as unknown as ProjectionSnapshotQueryShape,
            projectionTurns: {
              listByThreadId: () =>
                Effect.succeed([
                  {
                    pendingMessageId: `${id}:initial`,
                    turnId: "initial-run",
                    state,
                    completedAt: now,
                  },
                  {
                    pendingMessageId: "later-message",
                    turnId: "later-run",
                    state: "completed",
                    completedAt: now,
                  },
                ]),
            } as unknown as ProjectionTurnRepositoryShape,
            orchestrationEngine: {
              dispatch: (command: OrchestrationCommand) =>
                Effect.sync(() => {
                  commands.push(command);
                  return { sequence: commands.length };
                }),
            } as unknown as OrchestrationEngineShape,
          };
          yield* deliverGatewayCompletions(dependencies);
          yield* deliverGatewayCompletions(dependencies);
          if (state === "running") {
            expect(commands).toHaveLength(0);
            expect(yield* repository.pending()).toHaveLength(1);
            yield* repository.delivered(id, false);
            return;
          }
          expect(commands).toHaveLength(1);
          expect(commands[0]?.type).toBe("thread.activity.append");
          const command = commands[0];
          if (command?.type !== "thread.activity.append") throw new Error("missing activity");
          const unavailable = parentState === "archived" || parentState === "missing";
          expect(command.threadId).toBe(unavailable ? id : "parent");
          expect(command.activity.turnId).toBeNull();
          expect(command.activity.payload).toMatchObject({
            runId: "initial-run",
            status: state,
            summaryTruncated: true,
          });
          // A goal is reported as a note on the run's own outcome, never as a failure.
          expect(command.activity.tone).toBe(state === "error" ? "error" : "info");
          expect(JSON.stringify(command.activity.payload).includes("pursues a goal")).toBe(goal);
          expect(JSON.stringify(command.activity.payload)).not.toContain("wrong result");
          expect(JSON.stringify(command.activity.payload)).not.toContain("unrelated later error");
          expect(yield* repository.pending()).toHaveLength(0);
          expect((yield* repository.claimContext("parent", sequence, 16000)).length > 0).toBe(
            !unavailable,
          );
          yield* repository.settleContext(sequence, true, Effect.succeed(true));
        }),
    );
  }

  it.effect(
    "requires real completion and durable output acknowledgement, not idle or approval waits",
    () =>
      Effect.gen(function* () {
        const repository = yield* reserve("terminal-proof");
        const sql = yield* SqlClient.SqlClient;
        expect(yield* repository.hasCompletedRun("terminal-proof", "run")).toBe(false);
        yield* sql`INSERT INTO provider_runtime_events (event_id, thread_id, turn_id, event_type, event_json, persisted_at)
      VALUES ('terminal-proof', 'terminal-proof', 'run', 'turn.completed', '{"payload":{"state":"completed"}}', ${now})`;
        expect(yield* repository.isOutputSettled("terminal-proof")).toBe(false);
        expect(yield* repository.hasCompletedRun("terminal-proof", "other-run")).toBe(false);
        yield* sql`UPDATE provider_runtime_event_consumers SET last_acked_sequence = (SELECT MAX(sequence) FROM provider_runtime_events)`;
        expect(yield* repository.isOutputSettled("terminal-proof")).toBe(true);
        expect(yield* repository.hasCompletedRun("terminal-proof", "run")).toBe(true);
        yield* repository.delivered("terminal-proof", false);
      }),
  );

  it.effect("pins pre-start failures and goal history before later conversational turns", () =>
    Effect.gen(function* () {
      const repository = yield* reserve("history");
      const sql = yield* SqlClient.SqlClient;
      const append = (version: number, type: string, payload: object, occurredAt = now) => sql`
      INSERT INTO orchestration_events (event_id, aggregate_kind, stream_id, stream_version, event_type,
        occurred_at, actor_kind, payload_json, metadata_json)
      VALUES (${"history-event-" + version}, 'thread', 'history', ${version}, ${type}, ${occurredAt}, 'system', ${JSON.stringify(payload)}, '{}')`;
      yield* append(0, "thread.turn-start-requested", { messageId: "history:initial" });
      yield* append(1, "thread.session-set", {
        session: { status: "error", lastError: "initial startup failed" },
      });
      yield* append(2, "thread.turn-start-requested", { messageId: "later-message" });
      yield* append(3, "thread.session-set", {
        session: { status: "error", lastError: "later error" },
      });
      yield* append(4, "thread.meta-updated", { goal: "keep going" }, "2026-09-20T11:00:00.000Z");
      expect(yield* repository.initialFailure("history", "history:initial", settled)).toEqual({
        status: "error",
        error: "initial startup failed",
        completedAt: now,
      });
      expect(yield* repository.initialFailure("history", "unknown-message", settled)).toBeNull();
      expect(yield* repository.hasGoalHistory("history", now)).toBe(false);
      expect(yield* repository.hasGoalHistory("history", "2026-09-20T12:00:00.000Z")).toBe(true);
      yield* repository.delivered("history", false);
    }),
  );

  /** Appends `[type, status?, lastError?, occurredAt?]` events to a child's stream. */
  const appendChildEvents = (
    child: string,
    events: ReadonlyArray<
      readonly [type: string, status?: string, lastError?: string | undefined, occurredAt?: string]
    >,
  ) =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const [{ next } = { next: 0 }] = yield* sql<{ next: number }>`
        SELECT COALESCE(MAX(stream_version) + 1, 0) AS next FROM orchestration_events
        WHERE stream_id = ${child}`;
      for (const [index, [type, status, lastError, occurredAt]] of events.entries()) {
        const version = next + index;
        const payload =
          type === "thread.turn-start-requested"
            ? { messageId: status ?? `${child}:initial` }
            : { session: { status, lastError: lastError ?? null } };
        yield* sql`
          INSERT INTO orchestration_events (event_id, aggregate_kind, stream_id, stream_version,
            event_type, occurred_at, actor_kind, payload_json, metadata_json)
          VALUES (${`${child}-event-${version}`}, 'thread', ${child}, ${version}, ${type},
            ${occurredAt ?? now}, 'system', ${JSON.stringify(payload)}, '{}')`;
      }
    });

  it.effect("a session recovered during startup is not a pre-start failure", () =>
    Effect.gen(function* () {
      const repository = yield* reserve("recovered");
      // Codex closes the session while it starts, then Synara resumes it for the same request.
      yield* appendChildEvents("recovered", [
        ["thread.turn-start-requested"],
        ["thread.session-set", "starting"],
        ["thread.session-set", "ready"],
        ["thread.session-set", "stopped"],
      ]);
      // Too recent to tell a recovery from a failure yet.
      expect(
        yield* repository.initialFailure(
          "recovered",
          "recovered:initial",
          "2026-09-20T09:59:59.000Z",
        ),
      ).toBeNull();
      // Settled and never restarted: the run ended before its provider turn.
      expect(yield* repository.initialFailure("recovered", "recovered:initial", settled)).toEqual({
        status: "stopped",
        error: null,
        completedAt: now,
      });
      yield* appendChildEvents("recovered", [
        ["thread.session-set", "starting"],
        ["thread.session-set", "running"],
      ]);
      expect(
        yield* repository.initialFailure("recovered", "recovered:initial", settled),
      ).toBeNull();
      yield* repository.delivered("recovered", false);
    }),
  );

  it.effect("reports the end that follows a recovery, and ignores later requests' restarts", () =>
    Effect.gen(function* () {
      const refailed = yield* reserve("refailed");
      yield* appendChildEvents("refailed", [
        ["thread.turn-start-requested"],
        ["thread.session-set", "stopped"],
        ["thread.session-set", "starting"],
        ["thread.session-set", "error", "retry failed"],
      ]);
      expect(yield* refailed.initialFailure("refailed", "refailed:initial", settled)).toEqual({
        status: "error",
        error: "retry failed",
        completedAt: now,
      });
      yield* refailed.delivered("refailed", false);

      // A session started for a later message does not undo the initial run's failure.
      const superseded = yield* reserve("superseded");
      yield* appendChildEvents("superseded", [
        ["thread.turn-start-requested"],
        ["thread.session-set", "error", "startup failed"],
        ["thread.turn-start-requested", "later-message"],
        ["thread.session-set", "starting"],
        ["thread.session-set", "running"],
      ]);
      expect(yield* superseded.initialFailure("superseded", "superseded:initial", settled)).toEqual(
        { status: "error", error: "startup failed", completedAt: now },
      );
      yield* superseded.delivered("superseded", false);
    }),
  );

  it.effect("delivers the completed run of a child whose session restarted while starting", () =>
    Effect.gen(function* () {
      const id = "restarted-delivery";
      const repository = yield* reserve(id);
      const sql = yield* SqlClient.SqlClient;
      // The stop is recent, as it is when the delivery loop first sees it.
      yield* appendChildEvents(id, [
        ["thread.turn-start-requested"],
        ["thread.session-set", "starting"],
        ["thread.session-set", "stopped", undefined, new Date().toISOString()],
      ]);
      let turns: ReadonlyArray<object> = [];
      const commands: OrchestrationCommand[] = [];
      const child = {
        id: ThreadId.makeUnsafe(id),
        modelSelection: { provider: "codex", model: "test-model" },
        latestTurn: { turnId: "initial-run" },
        session: { status: "ready" },
        messages: [{ role: "assistant", turnId: "initial-run", text: "391" }],
      };
      const dependencies = {
        repository,
        snapshotQuery: {
          getThreadDetailById: () => Effect.succeed(Option.some(child)),
          getThreadShellById: (threadId: string) =>
            Effect.succeed(
              Option.some(
                threadId === id
                  ? child
                  : { id: "parent", archivedAt: null, session: { status: "ready" } },
              ),
            ),
        } as unknown as ProjectionSnapshotQueryShape,
        projectionTurns: {
          listByThreadId: () => Effect.succeed(turns),
        } as unknown as ProjectionTurnRepositoryShape,
        orchestrationEngine: {
          dispatch: (command: OrchestrationCommand) =>
            Effect.sync(() => {
              commands.push(command);
              return { sequence: commands.length };
            }),
        } as unknown as OrchestrationEngineShape,
      };

      yield* deliverGatewayCompletions(dependencies);
      // The session is restarted for the same request; still nothing to report.
      yield* appendChildEvents(id, [["thread.session-set", "starting"]]);
      yield* deliverGatewayCompletions(dependencies);
      expect(commands).toHaveLength(0);
      const ownRow = () =>
        repository
          .pending()
          .pipe(Effect.map((rows) => rows.find((row) => row.childThreadId === id)));
      expect((yield* ownRow())?.resultJson).toBeNull();

      // The restarted session runs the initial request to completion.
      turns = [
        {
          pendingMessageId: `${id}:initial`,
          turnId: "initial-run",
          state: "completed",
          completedAt: now,
        },
      ];
      yield* sql`INSERT INTO provider_runtime_events
        (event_id, thread_id, turn_id, event_type, event_json, persisted_at)
        VALUES (${id}, ${id}, 'initial-run', 'turn.completed', '{"payload":{"state":"completed"}}', ${now})`;
      yield* sql`UPDATE provider_runtime_event_consumers SET last_acked_sequence = (SELECT MAX(sequence) FROM provider_runtime_events)`;
      yield* deliverGatewayCompletions(dependencies);
      expect(commands).toHaveLength(1);
      expect(commands[0]).toMatchObject({
        type: "thread.activity.append",
        threadId: "parent",
        activity: {
          tone: "info",
          payload: { status: "completed", runId: "initial-run", error: null },
        },
      });
      expect(yield* ownRow()).toBeUndefined();
    }),
  );

  it.effect("replays the same receipt after a delivery crash and keeps the frozen result", () =>
    Effect.gen(function* () {
      const repository = yield* reserve("replay");
      yield* repository.saveResult(
        "replay",
        JSON.stringify({
          status: "completed",
          summary: "durable original",
          error: null,
          completedAt: now,
        }),
      );
      yield* repository.saveResult("replay", "must not replace first result");
      const rows = yield* repository.pending();
      expect(rows[0]?.resultJson).toContain("durable original");
      const receipts = new Map<string, string>();
      let attempts = 0;
      const dependencies = {
        repository,
        snapshotQuery: {
          getThreadDetailById: () => Effect.succeed(Option.none()),
          getThreadShellById: () => Effect.succeed(Option.some({ archivedAt: null })),
        } as unknown as ProjectionSnapshotQueryShape,
        projectionTurns: {} as ProjectionTurnRepositoryShape,
        orchestrationEngine: {
          dispatch: (command: OrchestrationCommand) =>
            Effect.suspend(() => {
              const fingerprint = fingerprintOrchestrationCommand(command).value;
              if (command.type !== "thread.activity.append") throw new Error("unexpected command");
              expect(command.createdAt).toBe(now);
              expect(command.activity.createdAt).toBe(now);
              const previous = receipts.get(command.commandId);
              if (previous !== undefined) expect(fingerprint).toBe(previous);
              receipts.set(command.commandId, fingerprint);
              attempts += 1;
              return attempts === 1
                ? Effect.fail(new Error("lost acknowledgement after commit"))
                : Effect.succeed({ sequence: 1 });
            }),
        } as unknown as OrchestrationEngineShape,
      };
      yield* deliverGatewayCompletions(dependencies);
      expect(yield* repository.pending()).toHaveLength(1);
      // Reconstruct the repository as a restarted server would; it has no memory of the first attempt.
      const restarted = yield* makeCompletionRepository;
      yield* deliverGatewayCompletions({ ...dependencies, repository: restarted });
      expect(receipts.size).toBe(1);
      expect(attempts).toBe(2);
      expect(yield* restarted.pending()).toHaveLength(0);
      const sql = yield* SqlClient.SqlClient;
      expect(
        (yield* sql`SELECT context_consumed FROM agent_gateway_completions WHERE child_thread_id = 'replay'`)[0],
      ).toMatchObject({ context_consumed: 0 });
    }),
  );
});
