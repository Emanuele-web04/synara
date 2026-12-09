import { ProviderCommandReactor } from "./Services/ProviderCommandReactor.ts";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { ProjectId, ThreadId, TurnId, type OrchestrationCommand } from "@synara/contracts";
import { Deferred, Duration, Effect, FileSystem, Layer, Option } from "effect";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ServerConfig } from "../config";
import {
  buildQuitInterruptCommand,
  buildQuitResumeRecord,
  captureCrashResumeRecord,
  claimQuitResumeRecord,
  claimQuitResumeRecordAtStartup,
  clearQuitResumeRecord,
  makeQuitResumeCoordinator,
  persistQuitResumeRecord,
  persistCrashResumeRecord,
  planQuitResumeTurns,
  prepareQuitResume,
  QUIT_RESUME_CLAIM_MAX_AGE_MS,
  readPendingQuitResumeRecord,
  readQuitResumeRecord,
  resumeQuitInterruptedChats,
  type QuitResumeRecord,
  type QuitResumeThread,
} from "./quitResume.ts";
import { OrchestrationEngineService } from "./Services/OrchestrationEngine.ts";
import { ProjectionPendingInteractionRepository } from "../persistence/Services/ProjectionPendingInteractions.ts";
import { ProjectionSnapshotQuery } from "./Services/ProjectionSnapshotQuery.ts";
import { ProjectionTurnRepository } from "../persistence/Services/ProjectionTurns.ts";

const RECORD_ID = "record-1";
const RECORDED_AT = "2026-06-14T10:00:00.000Z";
const BEFORE_RECORD = "2026-06-14T09:59:00.000Z";
const AFTER_RECORD = "2026-06-14T10:00:30.000Z";
const NOW = "2026-06-14T10:05:00.000Z";
const PROMPT = "Synara was closed while this chat was still running. Continue where you left off.";

const threadId = (id: string) => ThreadId.makeUnsafe(id);
const turnId = (id: string) => TurnId.makeUnsafe(id);
const PROJECT = ProjectId.makeUnsafe("project-1");

const makeLatestTurn = (
  id: string,
  state: NonNullable<QuitResumeThread["latestTurn"]>["state"] = "interrupted",
  completedAt: string = AFTER_RECORD,
): NonNullable<QuitResumeThread["latestTurn"]> => ({
  turnId: turnId(id),
  state,
  requestedAt: "2026-06-14T09:00:00.000Z",
  startedAt: "2026-06-14T09:00:01.000Z",
  completedAt: state === "running" ? null : completedAt,
  assistantMessageId: null,
});

const makeSession = (
  id: string,
  overrides: Partial<NonNullable<QuitResumeThread["session"]>> = {},
): NonNullable<QuitResumeThread["session"]> => ({
  threadId: threadId(id),
  providerName: "codex",
  runtimeMode: "full-access",
  status: "running",
  activeTurnId: turnId(`${id}-turn`),
  lastError: null,
  updatedAt: "2026-06-14T09:00:01.000Z",
  ...overrides,
});

const makeThread = (id: string, overrides: Partial<QuitResumeThread> = {}): QuitResumeThread => ({
  id: threadId(id),
  projectId: PROJECT,
  deletedAt: null,
  archivedAt: null,
  latestTurn: makeLatestTurn(`${id}-turn`),
  session: null,
  runtimeMode: "full-access",
  interactionMode: "default",
  ...overrides,
});

/** A thread whose latest turn is genuinely running right now. */
const makeRunningThread = (id: string, overrides: Partial<QuitResumeThread> = {}) =>
  makeThread(id, {
    latestTurn: makeLatestTurn(`${id}-turn`, "running"),
    session: makeSession(id),
    ...overrides,
  });

const makeRecord = (
  threads: ReadonlyArray<{ threadId: string; turnId: string | null }>,
): QuitResumeRecord => ({
  version: 1,
  recordId: RECORD_ID,
  recordedAt: RECORDED_AT,
  continuationPrompt: PROMPT,
  threads: threads.map((entry) => ({
    threadId: threadId(entry.threadId),
    turnId: entry.turnId === null ? null : turnId(entry.turnId),
  })),
});

/** A thread whose provider is still connecting: session starting, no turn yet. */
const makeConnectingThread = (id: string, overrides: Partial<QuitResumeThread> = {}) =>
  makeThread(id, {
    latestTurn: null,
    session: makeSession(id, { status: "starting", activeTurnId: null }),
    ...overrides,
  });

const liveProjects = [{ id: PROJECT, deletedAt: null }];

describe("crash recovery", () => {
  it("captures orphaned running work before reconciliation and preserves human decision gates", async () => {
    const threads = [
      makeRunningThread("running"),
      makeRunningThread("resumed"),
      makeRunningThread("heartbeat"),
      makeRunningThread("agent-turn"),
      { ...makeRunningThread("delegated"), creationSource: "synara_mcp" },
      { ...makeRunningThread("external-delegated"), creationSource: "external_mcp" },
      makeRunningThread("unknown-prompt"),
      { ...makeRunningThread("approval"), hasPendingApprovals: true },
      { ...makeRunningThread("question"), hasPendingUserInput: true },
      makeRunningThread("durable-callback"),
      { ...makeRunningThread("child"), parentThreadId: threadId("running") },
      { ...makeRunningThread("goal"), goal: "finish" },
      { ...makeRunningThread("scheduled"), creationSource: "automation_run" },
      makeRunningThread("archived", { archivedAt: NOW }),
      makeThread("stopped"),
      makeConnectingThread("starting"),
    ];
    const record = await Effect.runPromise(
      captureCrashResumeRecord.pipe(
        Effect.provideService(ProviderCommandReactor, {
          withRestartOrphanedThread: (_threadId, effect) => effect.pipe(Effect.map(Option.some)),
        } as Pick<
          (typeof ProviderCommandReactor)["Service"],
          "withRestartOrphanedThread"
        > as never),
        Effect.provideService(OrchestrationEngineService, {
          getReadModel: () =>
            Effect.succeed({
              threads: threads.map((thread) => ({ ...thread, messages: [] })),
              projects: liveProjects,
            }),
        } as never),
        Effect.provideService(ProjectionPendingInteractionRepository, {
          listUnsettled: () => Effect.succeed([{ threadId: threadId("durable-callback") }]),
        } as never),
        Effect.provideService(ProjectionTurnRepository, {
          getByTurnId: () => Effect.succeed(Option.none()),
        } as never),
        Effect.provideService(ProjectionSnapshotQuery, {
          getThreadDetailSnapshotById: (id: string) =>
            Effect.succeed(
              Option.some({
                snapshotSequence: 0,
                historyRevisionSequence: 0,
                thread: {
                  ...threads.find((thread) => thread.id === id),
                  messages:
                    id === "resumed" || id === "heartbeat"
                      ? [
                          {
                            id:
                              id === "resumed"
                                ? "quit-resume:previous:resumed"
                                : "scheduled-message",
                            role: "user",
                            turnId: `${id}-turn`,
                            dispatchOrigin: "automation",
                          },
                        ]
                      : id === "unknown-prompt"
                        ? []
                        : [
                            {
                              id: `message:${id}`,
                              role: "user",
                              turnId: `${id}-turn`,
                              ...(id === "agent-turn" ? { dispatchOrigin: "agent" } : {}),
                            },
                          ],
                },
              }),
            ),
        } as never),
      ),
    );
    expect(record.kind).toBe("record");
    if (record.kind !== "record") throw new Error("missing recovery record");
    expect(record.record.threads).toEqual([
      { threadId: threadId("running"), turnId: turnId("running-turn") },
      { threadId: threadId("resumed"), turnId: turnId("resumed-turn") },
    ]);
    const plan = planQuitResumeTurns({
      record: record.record,
      threads: [makeThread("running")],
      projects: liveProjects,
    });
    expect(plan.commands).toHaveLength(1);
    expect(plan.commands[0]).toMatchObject({
      type: "thread.turn.resume",
      threadId: "running",
      resumePrecondition: { recordedTurnId: "running-turn" },
    });
  });
  it("does not guess that human callbacks are absent when their durable read fails", async () => {
    const captured = await Effect.runPromise(
      captureCrashResumeRecord.pipe(
        Effect.provideService(ProviderCommandReactor, {
          withRestartOrphanedThread: (_threadId, effect) => effect.pipe(Effect.map(Option.some)),
        } as Pick<
          (typeof ProviderCommandReactor)["Service"],
          "withRestartOrphanedThread"
        > as never),
        Effect.provideService(OrchestrationEngineService, {
          getReadModel: () => Effect.succeed({ threads: [makeRunningThread("running")] }),
        } as never),
        Effect.provideService(ProjectionPendingInteractionRepository, {
          listUnsettled: () => Effect.fail(new Error("unavailable")),
        } as never),
        Effect.provideService(ProjectionTurnRepository, {
          getByTurnId: () => Effect.succeed(Option.none()),
        } as never),
        Effect.provideService(ProjectionSnapshotQuery, {} as never),
      ),
    );
    expect(captured).toEqual({ kind: "absent" });
  });
});

describe("buildQuitResumeRecord", () => {
  it("does not remember active-looking work after a Stop was already accepted", () => {
    const record = buildQuitResumeRecord({
      request: {
        threadIds: [threadId("running"), threadId("starting")],
        continuationPrompt: PROMPT,
      },
      threads: [
        makeRunningThread("running", {
          usageLimitRecoveryCancelledTurnId: turnId("running-turn"),
          usageLimitRecoveryCancelledAt: BEFORE_RECORD,
        }),
        makeConnectingThread("starting", {
          usageLimitRecoveryCancelledTurnId: null,
          usageLimitRecoveryCancelledAt: BEFORE_RECORD,
        }),
      ],
      recordId: RECORD_ID,
      now: RECORDED_AT,
    });
    expect(record.threads).toEqual([]);
  });

  it("snapshots only threads that are in flight right now, dropping unknown, deleted, idle, and duplicate ids", () => {
    const record = buildQuitResumeRecord({
      request: {
        threadIds: [
          threadId("a"),
          threadId("finished"),
          threadId("a"),
          threadId("gone"),
          threadId("deleted"),
          threadId("connecting"),
          threadId("reconnecting"),
          threadId("b"),
        ],
        continuationPrompt: PROMPT,
      },
      threads: [
        makeRunningThread("a"),
        // Finished while the dialog was open: nothing to resume.
        makeThread("finished", { latestTurn: makeLatestTurn("finished-turn", "completed") }),
        makeRunningThread("deleted", { deletedAt: "2026-06-14T09:30:00.000Z" }),
        // Provider still starting: in flight, but no turn to name yet.
        makeConnectingThread("connecting"),
        makeConnectingThread("reconnecting", {
          latestTurn: makeLatestTurn("reconnecting-old", "completed", BEFORE_RECORD),
        }),
        makeRunningThread("b"),
      ],
      recordId: RECORD_ID,
      now: RECORDED_AT,
    });

    expect(record).toEqual({
      version: 1,
      recordId: RECORD_ID,
      recordedAt: RECORDED_AT,
      continuationPrompt: PROMPT,
      threads: [
        { threadId: threadId("a"), turnId: turnId("a-turn") },
        { threadId: threadId("connecting"), turnId: null },
        { threadId: threadId("reconnecting"), turnId: null },
        { threadId: threadId("b"), turnId: turnId("b-turn") },
      ],
    });
  });
});

describe("buildQuitInterruptCommand", () => {
  it("derives a deterministic command id and targets the recorded turn when there is one", () => {
    expect(
      buildQuitInterruptCommand({
        threadId: threadId("a"),
        turnId: turnId("a-turn"),
        recordId: RECORD_ID,
        recordedAt: RECORDED_AT,
      }),
    ).toEqual({
      type: "thread.turn.interrupt",
      commandId: `quit-resume-interrupt:${RECORD_ID}:a`,
      threadId: threadId("a"),
      turnId: turnId("a-turn"),
      createdAt: RECORDED_AT,
    });
    expect(
      buildQuitInterruptCommand({
        threadId: threadId("b"),
        turnId: null,
        recordId: RECORD_ID,
        recordedAt: RECORDED_AT,
      }),
    ).not.toHaveProperty("turnId");
  });
});

describe("planQuitResumeTurns", () => {
  it("skips explicitly stopped work, including a quit recorded before a turn was assigned", () => {
    const plan = planQuitResumeTurns({
      record: makeRecord([
        { threadId: "stopped", turnId: "stopped-turn" },
        { threadId: "stopped-before-start", turnId: null },
        { threadId: "stopped-during-reconnect", turnId: null },
        { threadId: "still-eligible", turnId: "still-eligible-turn" },
      ]),
      threads: [
        makeThread("stopped", {
          usageLimitRecoveryCancelledTurnId: turnId("stopped-turn"),
          usageLimitRecoveryCancelledAt: AFTER_RECORD,
        }),
        makeThread("stopped-before-start", {
          latestTurn: null,
          usageLimitRecoveryCancelledTurnId: null,
          usageLimitRecoveryCancelledAt: AFTER_RECORD,
        }),
        makeThread("stopped-during-reconnect", {
          usageLimitRecoveryCancelledTurnId: turnId("stopped-during-reconnect-turn"),
          usageLimitRecoveryCancelledAt: AFTER_RECORD,
        }),
        makeThread("still-eligible", {
          usageLimitRecoveryCancelledTurnId: turnId("older-turn"),
          usageLimitRecoveryCancelledAt: BEFORE_RECORD,
        }),
      ],
      projects: liveProjects,
    });

    expect(plan.commands.map((command) => command.threadId)).toEqual([threadId("still-eligible")]);
    expect(plan.skipped).toEqual([
      { threadId: threadId("stopped"), reason: "turn-stopped" },
      { threadId: threadId("stopped-before-start"), reason: "turn-stopped" },
      { threadId: threadId("stopped-during-reconnect"), reason: "turn-stopped" },
    ]);
  });

  it("plans a hidden continuation for each unchanged thread", () => {
    const plan = planQuitResumeTurns({
      record: makeRecord([{ threadId: "a", turnId: "a-turn" }]),
      threads: [makeThread("a", { runtimeMode: "approval-required", interactionMode: "plan" })],
      projects: liveProjects,
    });

    expect(plan.skipped).toEqual([]);
    expect(plan.commands).toEqual([
      {
        // A hidden continuation: the prompt reaches the provider, not the chat.
        type: "thread.turn.resume",
        commandId: `quit-resume:${RECORD_ID}:a`,
        threadId: threadId("a"),
        continuationPrompt: PROMPT,
        // Re-checked by the decider inside the serialized dispatch.
        resumePrecondition: { recordedTurnId: turnId("a-turn"), recordedAt: RECORDED_AT },
        createdAt: RECORDED_AT,
      },
    ]);
  });

  it("resumes turns that ended as interrupted or error, not ones that completed on their own", () => {
    const plan = planQuitResumeTurns({
      record: makeRecord([
        { threadId: "interrupted", turnId: "interrupted-turn" },
        { threadId: "errored", turnId: "errored-turn" },
        // A later turn interrupted by the quit still counts as "where you left off".
        { threadId: "superseded", turnId: "superseded-turn" },
        { threadId: "completed", turnId: "completed-turn" },
        { threadId: "completed-later", turnId: "completed-later-turn" },
      ]),
      threads: [
        makeThread("interrupted"),
        makeThread("errored", { latestTurn: makeLatestTurn("errored-turn", "error") }),
        makeThread("superseded", { latestTurn: makeLatestTurn("superseded-turn-2") }),
        makeThread("completed", { latestTurn: makeLatestTurn("completed-turn", "completed") }),
        makeThread("completed-later", {
          latestTurn: makeLatestTurn("completed-later-turn-2", "completed", AFTER_RECORD),
        }),
      ],
      projects: liveProjects,
    });

    expect(plan.commands.map((command) => command.threadId)).toEqual([
      threadId("interrupted"),
      threadId("errored"),
      threadId("superseded"),
    ]);
    expect(plan.skipped).toEqual([
      { threadId: threadId("completed"), reason: "turn-completed" },
      { threadId: threadId("completed-later"), reason: "turn-completed" },
    ]);
  });

  it("resumes chats that were still connecting at quit unless a turn completed since", () => {
    const plan = planQuitResumeTurns({
      record: makeRecord([
        { threadId: "fresh", turnId: null },
        { threadId: "follow-up", turnId: null },
        { threadId: "started-then-stopped", turnId: null },
        { threadId: "answered", turnId: null },
      ]),
      threads: [
        // Never reached the provider: still no turn after restart reconciliation.
        makeThread("fresh", { latestTurn: null }),
        // Previous turn had completed before the record; the new one never started.
        makeThread("follow-up", {
          latestTurn: makeLatestTurn("follow-up-old", "completed", BEFORE_RECORD),
        }),
        // The pending turn started after the record and was interrupted by the quit.
        makeThread("started-then-stopped", {
          latestTurn: { ...makeLatestTurn("started-turn"), startedAt: AFTER_RECORD },
        }),
        // A turn finished on its own after the record: nothing left to continue.
        makeThread("answered", {
          latestTurn: makeLatestTurn("answered-turn", "completed", AFTER_RECORD),
        }),
      ],
      projects: liveProjects,
    });

    expect(plan.commands.map((command) => command.threadId)).toEqual([
      threadId("fresh"),
      threadId("follow-up"),
      threadId("started-then-stopped"),
    ]);
    expect(plan.commands[0]?.resumePrecondition).toEqual({
      recordedTurnId: null,
      recordedAt: RECORDED_AT,
    });
    expect(plan.skipped).toEqual([{ threadId: threadId("answered"), reason: "turn-completed" }]);
  });

  it("skips threads that are missing, deleted, archived, project-less, or in flight", () => {
    const plan = planQuitResumeTurns({
      record: makeRecord([
        { threadId: "missing", turnId: "missing-turn" },
        { threadId: "deleted", turnId: "deleted-turn" },
        { threadId: "archived", turnId: "archived-turn" },
        { threadId: "orphan", turnId: "orphan-turn" },
        { threadId: "running", turnId: "running-turn" },
        { threadId: "connecting", turnId: "connecting-turn" },
        { threadId: "ok", turnId: "ok-turn" },
      ]),
      threads: [
        makeThread("deleted", { deletedAt: "2026-06-14T10:01:00.000Z" }),
        makeThread("archived", { archivedAt: "2026-06-14T10:01:00.000Z" }),
        makeThread("orphan", { projectId: ProjectId.makeUnsafe("project-gone") }),
        makeRunningThread("running"),
        makeConnectingThread("connecting"),
        makeThread("ok"),
      ],
      projects: [...liveProjects, { id: ProjectId.makeUnsafe("project-gone"), deletedAt: NOW }],
    });

    expect(plan.commands.map((command) => command.threadId)).toEqual([threadId("ok")]);
    expect(plan.skipped).toEqual([
      { threadId: threadId("missing"), reason: "thread-missing" },
      { threadId: threadId("deleted"), reason: "thread-deleted" },
      { threadId: threadId("archived"), reason: "thread-archived" },
      { threadId: threadId("orphan"), reason: "project-missing" },
      { threadId: threadId("running"), reason: "turn-in-flight" },
      { threadId: threadId("connecting"), reason: "turn-in-flight" },
    ]);
  });
});

describe("quit resume record file", () => {
  const serverConfigLayer = ServerConfig.layerTest(process.cwd(), {
    prefix: "synara-quit-resume-",
  }).pipe(Layer.provide(NodeServices.layer));
  const testLayer = Layer.merge(NodeServices.layer, serverConfigLayer);
  const run = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Effect.runPromise(effect.pipe(Effect.provide(testLayer)) as Effect.Effect<A, E, never>);

  // Claims expire by wall-clock age; pin the clock to the fixtures' quit time.
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(NOW));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("drops a claim that has outlived QUIT_RESUME_CLAIM_MAX_AGE_MS instead of replaying it", async () => {
    const record = makeRecord([{ threadId: "a", turnId: "a-turn" }]);
    const result = await run(
      Effect.gen(function* () {
        const config = yield* ServerConfig;
        const path = config.quitResumeStatePath;
        yield* persistQuitResumeRecord({ path, record });
        const claimed = yield* claimQuitResumeRecord(path);
        vi.setSystemTime(Date.parse(RECORDED_AT) + QUIT_RESUME_CLAIM_MAX_AGE_MS + 1);
        const pending = yield* readPendingQuitResumeRecord(path);
        const reclaimed = yield* claimQuitResumeRecord(path);
        const claimFile = yield* readQuitResumeRecord(`${path}.claimed`);
        return { path, claimed, pending, reclaimed, claimFile };
      }),
    );
    expect(result.claimed).toEqual({ kind: "record", record, claimPath: `${result.path}.claimed` });
    expect(result.pending).toEqual({ kind: "absent" });
    expect(result.reclaimed).toEqual({ kind: "absent" });
    expect(result.claimFile).toEqual({ kind: "absent" });
  });

  it("retains a continuation in memory when the atomic recovery write cannot succeed", async () => {
    const record = makeRecord([{ threadId: "a", turnId: "a-turn" }]);
    const fallback = await run(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const root = yield* fs.makeTempDirectoryScoped({ prefix: "crash-resume-unwritable-" });
        const blocker = `${root}/blocked`;
        yield* fs.writeFileString(blocker, "a file, not a writable parent directory");
        return yield* persistCrashResumeRecord({ path: `${blocker}/resume.json`, record });
      }).pipe(Effect.scoped),
    );
    expect(fallback).toEqual({ kind: "record", record });
    if (fallback.kind !== "record") throw new Error("lost crash recovery intent");
    const plan = planQuitResumeTurns({
      record: fallback.record,
      threads: [makeThread("a")],
      projects: liveProjects,
    });
    expect(plan.commands).toHaveLength(1);
    expect(plan.commands[0]?.threadId).toBe("a");
  });

  it("persists, reads, and clears the record; missing reads as absent, corrupt as invalid", async () => {
    const record = makeRecord([{ threadId: "a", turnId: "a-turn" }]);
    const result = await run(
      Effect.gen(function* () {
        const config = yield* ServerConfig;
        const path = config.quitResumeStatePath;
        const missing = yield* readQuitResumeRecord(path);
        yield* persistQuitResumeRecord({ path, record });
        const persisted = yield* readQuitResumeRecord(path);
        yield* clearQuitResumeRecord(path);
        const cleared = yield* readQuitResumeRecord(path);
        // Clearing twice is fine (force remove).
        yield* clearQuitResumeRecord(path);
        const fs = yield* FileSystem.FileSystem;
        yield* fs.writeFileString(path, "{ not json");
        const corrupt = yield* readQuitResumeRecord(path);
        yield* fs.writeFileString(path, "   \n");
        const empty = yield* readQuitResumeRecord(path);
        yield* clearQuitResumeRecord(path);
        return { missing, persisted, cleared, corrupt, empty };
      }),
    );

    expect(result.missing).toEqual({ kind: "absent" });
    expect(result.persisted).toEqual({ kind: "record", record });
    expect(result.cleared).toEqual({ kind: "absent" });
    expect(result.corrupt).toEqual({ kind: "invalid" });
    expect(result.empty).toEqual({ kind: "invalid" });
  });

  it("retains a claimed record when a startup cannot read it and recovers it later", async () => {
    const record = makeRecord([{ threadId: "a", turnId: "a-turn" }]);
    const result = await run(
      Effect.gen(function* () {
        const config = yield* ServerConfig;
        const fs = yield* FileSystem.FileSystem;
        const path = config.quitResumeStatePath;
        const claimPath = `${path}.claimed`;
        yield* persistQuitResumeRecord({ path, record });
        // Simulate the previous process dying immediately after the atomic rename.
        yield* fs.rename(path, claimPath);

        const unavailable = yield* claimQuitResumeRecord(path).pipe(
          Effect.provideService(FileSystem.FileSystem, {
            ...fs,
            readFileString: () => Effect.fail(new Error("transient read failure")),
          } as never),
        );
        const retained = yield* fs.exists(claimPath);
        const recovered = yield* claimQuitResumeRecord(path);
        if (recovered.kind === "record" && recovered.claimPath !== undefined) {
          yield* clearQuitResumeRecord(recovered.claimPath);
        }
        return { claimPath, unavailable, retained, recovered };
      }),
    );

    expect(result.unavailable).toEqual({ kind: "unavailable", claimPath: result.claimPath });
    expect(result.retained).toBe(true);
    expect(result.recovered).toEqual({ kind: "record", record, claimPath: result.claimPath });
  });

  it("claims durably, survives a startup crash, and leaves a newer quit record alone", async () => {
    const first = makeRecord([{ threadId: "a", turnId: "a-turn" }]);
    const second = { ...first, recordId: "record-2" };
    const result = await run(
      Effect.gen(function* () {
        const config = yield* ServerConfig;
        const path = config.quitResumeStatePath;
        const nothing = yield* claimQuitResumeRecord(path);
        yield* persistQuitResumeRecord({ path, record: first });
        const claimed = yield* claimQuitResumeRecord(path);
        const afterClaim = yield* readQuitResumeRecord(path);
        const pendingAfterCrash = yield* readPendingQuitResumeRecord(path);
        const reclaimedAfterCrash = yield* claimQuitResumeRecord(path);
        // A quit prepared while startup is still dispatching must keep its own record.
        yield* persistQuitResumeRecord({ path, record: second });
        const newerWhileClaimed = yield* readQuitResumeRecord(path);
        if (claimed.kind === "record" && claimed.claimPath !== undefined) {
          yield* clearQuitResumeRecord(claimed.claimPath);
        }
        const next = yield* claimQuitResumeRecord(path);
        if (next.kind === "record" && next.claimPath !== undefined) {
          yield* clearQuitResumeRecord(next.claimPath);
        }
        yield* persistQuitResumeRecord({ path, record: first });
        const concurrent = yield* Effect.all(
          [claimQuitResumeRecord(path), claimQuitResumeRecord(path)],
          { concurrency: "unbounded" },
        );
        return {
          path,
          nothing,
          claimed,
          afterClaim,
          pendingAfterCrash,
          reclaimedAfterCrash,
          newerWhileClaimed,
          next,
          concurrent,
        };
      }),
    );

    const claimPath = `${result.path}.claimed`;
    expect(result.nothing).toEqual({ kind: "absent" });
    expect(result.claimed).toEqual({ kind: "record", record: first, claimPath });
    expect(result.afterClaim).toEqual({ kind: "absent" });
    expect(result.pendingAfterCrash).toEqual({ kind: "record", record: first });
    expect(result.reclaimedAfterCrash).toEqual({ kind: "record", record: first, claimPath });
    expect(result.newerWhileClaimed).toEqual({ kind: "record", record: second });
    expect(result.next).toEqual({ kind: "record", record: second, claimPath });
    expect(result.concurrent.filter((entry) => entry.kind === "record")).toHaveLength(1);
    expect(result.concurrent.some((entry) => entry.kind !== "record")).toBe(true);
  });

  it("supersedes a stale resume claim with a newer quit-without-resume record", async () => {
    const older = makeRecord([{ threadId: "a", turnId: "a-turn" }]);
    const newer = { ...older, recordId: "newer-stop", threads: [] };
    const result = await run(
      Effect.gen(function* () {
        const config = yield* ServerConfig;
        const path = config.quitResumeStatePath;
        yield* persistQuitResumeRecord({ path, record: older });
        yield* claimQuitResumeRecord(path);
        yield* persistQuitResumeRecord({ path, record: newer });
        const pending = yield* readPendingQuitResumeRecord(path);
        const claimed = yield* claimQuitResumeRecord(path);
        const remaining = yield* readQuitResumeRecord(path);
        return { path, pending, claimed, remaining };
      }),
    );
    expect(result.pending).toEqual({ kind: "record", record: newer });
    expect(result.claimed).toEqual({
      kind: "record",
      record: newer,
      claimPath: `${result.path}.claimed`,
    });
    expect(result.remaining).toEqual({ kind: "absent" });
  });

  it("retains a claimed record after partial dispatch and clears it only after an idempotent retry", async () => {
    const record = makeRecord([
      { threadId: "a", turnId: "a-turn" },
      { threadId: "b", turnId: "b-turn" },
    ]);
    const result = await run(
      Effect.gen(function* () {
        const config = yield* ServerConfig;
        const path = config.quitResumeStatePath;
        yield* persistQuitResumeRecord({ path, record });
        const claimed = yield* claimQuitResumeRecord(path);
        if (claimed.kind !== "record" || claimed.claimPath === undefined) {
          throw new Error("record was not durably claimed");
        }

        const firstAttempts: OrchestrationCommand[] = [];
        yield* resumeQuitInterruptedChats(claimed).pipe(
          Effect.provideService(OrchestrationEngineService, {
            getReadModel: () =>
              Effect.succeed({
                threads: [makeThread("a"), makeThread("b")],
                projects: liveProjects,
              }),
            dispatch: (command: OrchestrationCommand) =>
              Effect.sync(() => firstAttempts.push(command)).pipe(
                Effect.andThen(
                  command.type === "thread.turn.resume" && command.threadId === threadId("b")
                    ? Effect.fail(new Error("process exited during dispatch"))
                    : Effect.void,
                ),
              ),
          } as never),
        );
        const retained = yield* readQuitResumeRecord(claimed.claimPath);

        const reclaimed = yield* claimQuitResumeRecord(path);
        const retryAttempts: OrchestrationCommand[] = [];
        yield* resumeQuitInterruptedChats(reclaimed).pipe(
          Effect.provideService(OrchestrationEngineService, {
            getReadModel: () =>
              Effect.succeed({
                threads: [makeThread("a"), makeThread("b")],
                projects: liveProjects,
              }),
            dispatch: (command: OrchestrationCommand) =>
              Effect.sync(() => {
                retryAttempts.push(command);
              }),
          } as never),
        );
        const cleared = yield* readQuitResumeRecord(claimed.claimPath);
        return { claimed, reclaimed, retained, cleared, firstAttempts, retryAttempts };
      }),
    );

    expect(result.retained).toEqual({ kind: "record", record });
    expect(result.reclaimed).toEqual(result.claimed);
    expect(result.cleared).toEqual({ kind: "absent" });
    expect(result.firstAttempts.map((command) => command.commandId)).toEqual([
      `quit-resume:${RECORD_ID}:a`,
      `quit-resume:${RECORD_ID}:b`,
    ]);
    // Receipt identity includes the entire command, not just its ID.
    expect(result.retryAttempts).toEqual(result.firstAttempts);
    expect(
      result.retryAttempts.every(
        (command) => command.type === "thread.turn.resume" && command.createdAt === RECORDED_AT,
      ),
    ).toBe(true);
  });

  it("records quit without resume before stopping the active turn", async () => {
    const dispatched: OrchestrationCommand[] = [];
    const result = await run(
      Effect.gen(function* () {
        const config = yield* ServerConfig;
        const prepared = yield* prepareQuitResume({
          request: { threadIds: [threadId("a")], continuationPrompt: PROMPT, resume: false },
          recordPath: config.quitResumeStatePath,
          getReadModel: () => Effect.succeed({ threads: [makeRunningThread("a")] }),
          dispatch: (command) =>
            Effect.sync(() => {
              dispatched.push(command);
            }),
        });
        const pending = yield* readPendingQuitResumeRecord(config.quitResumeStatePath);
        return { prepared, pending };
      }),
    );
    expect(result.prepared.recordedThreadIds).toEqual([]);
    expect(result.pending).toMatchObject({ kind: "record", record: { threads: [] } });
    expect(dispatched).toMatchObject([
      { type: "thread.turn.interrupt", threadId: threadId("a"), requestedBy: "user" },
    ]);
  });

  it("prepareQuitResume records in-flight threads, interrupts them, and drops the record if the quit never happens", async () => {
    const dispatched: OrchestrationCommand[] = [];
    const result = await run(
      Effect.gen(function* () {
        const config = yield* ServerConfig;
        const path = config.quitResumeStatePath;
        const quit = makeQuitResumeCoordinator({
          recordPath: path,
          abandonAfter: Duration.millis(50),
        });
        const prepared = yield* quit.prepareQuitResume({
          request: {
            threadIds: [threadId("a"), threadId("connecting"), threadId("finished")],
            continuationPrompt: PROMPT,
          },
          getReadModel: () =>
            Effect.succeed({
              threads: [
                makeRunningThread("a"),
                makeConnectingThread("connecting"),
                makeThread("finished", {
                  latestTurn: makeLatestTurn("finished-turn", "completed"),
                }),
              ],
            }),
          dispatch: (command) =>
            Effect.sync(() => {
              dispatched.push(command);
            }),
        });
        const persisted = yield* readQuitResumeRecord(path);
        // Still alive well after the abandon delay → the quit was cancelled.
        const abandoned = yield* Effect.sleep(Duration.millis(400)).pipe(
          Effect.andThen(readQuitResumeRecord(path)),
        );
        return { prepared, persisted, abandoned };
      }),
    );

    expect(result.prepared.recordedThreadIds).toEqual([threadId("a"), threadId("connecting")]);
    expect(result.persisted.kind).toBe("record");
    if (result.persisted.kind === "record") {
      expect(result.persisted.record).not.toHaveProperty("confirmationId");
      expect(result.persisted.record.threads).toEqual([
        { threadId: threadId("a"), turnId: turnId("a-turn") },
        { threadId: threadId("connecting"), turnId: null },
      ]);
      expect(result.persisted.record.recordedAt).toBe(result.prepared.recordedAt);
    }
    expect(dispatched).toEqual([
      expect.objectContaining({
        type: "thread.turn.interrupt",
        threadId: threadId("a"),
        turnId: turnId("a-turn"),
      }),
      expect.objectContaining({ type: "thread.turn.interrupt", threadId: threadId("connecting") }),
    ]);
    expect(dispatched[1]).not.toHaveProperty("turnId");
    expect(result.abandoned).toEqual({ kind: "absent" });
  });

  it("durably disables resume after losing an otherwise durable prepare reply", async () => {
    const result = await run(
      Effect.gen(function* () {
        const config = yield* ServerConfig;
        const path = config.quitResumeStatePath;
        const quit = makeQuitResumeCoordinator({
          recordPath: path,
          abandonAfter: Duration.hours(1),
        });
        const confirmationId = "lost-prepare-reply";
        const lostReply = yield* quit
          .prepareQuitResume({
            request: { confirmationId, threadIds: [threadId("a")], continuationPrompt: PROMPT },
            getReadModel: () => Effect.succeed({ threads: [makeRunningThread("a")] }),
            dispatch: () => Effect.void,
          })
          .pipe(Effect.andThen(Effect.fail("prepare reply was lost")), Effect.exit);
        expect(lostReply._tag).toBe("Failure");
        const armed = yield* readQuitResumeRecord(path);
        expect(armed).toMatchObject({
          kind: "record",
          record: { confirmationId, threads: [{ threadId: threadId("a") }] },
        });

        expect(yield* quit.cancelQuitResume({ confirmationId })).toEqual({ canceled: true });
        // Startup suppresses crash resume whenever the read is present. An empty
        // explicit record must survive restarts until it is claimed exactly once.
        const marker = yield* readQuitResumeRecord(path);
        const claimed = yield* claimQuitResumeRecordAtStartup;
        expect(claimed).toEqual(marker);
        const getReadModel = vi.fn(() => Effect.void);
        const dispatch = vi.fn(() => Effect.void);
        yield* resumeQuitInterruptedChats(claimed).pipe(
          Effect.provideService(OrchestrationEngineService, { getReadModel, dispatch } as never),
        );
        expect(getReadModel).not.toHaveBeenCalled();
        expect(dispatch).not.toHaveBeenCalled();
        return yield* readQuitResumeRecord(path).pipe(
          Effect.map((remaining) => ({ marker, remaining })),
        );
      }),
    );
    expect(result.marker).toMatchObject({
      kind: "record",
      record: { canceled: true, threads: [] },
    });
    expect(result.remaining).toEqual({ kind: "absent" });
  });

  it("fences a delayed prepare and all same-process retries after cancellation", async () => {
    await run(
      Effect.gen(function* () {
        const config = yield* ServerConfig;
        const path = config.quitResumeStatePath;
        const quit = makeQuitResumeCoordinator({ recordPath: path });
        const readStarted = yield* Deferred.make<void>();
        const releaseRead = yield* Deferred.make<void>();
        const confirmationId = "snapshot-preparing";
        const readModel = { threads: [makeRunningThread("a")] };
        const dispatch = vi.fn(() => Effect.void);
        const prepare = {
          request: { confirmationId, threadIds: [threadId("a")], continuationPrompt: PROMPT },
          getReadModel: () =>
            Deferred.succeed(readStarted, undefined).pipe(
              Effect.andThen(Deferred.await(releaseRead)),
              Effect.as(readModel),
            ),
          dispatch,
        };
        const pending = yield* quit.prepareQuitResume(prepare).pipe(Effect.exit, Effect.forkChild);
        yield* Deferred.await(readStarted);
        // Neither RPC can observe a committed prepare yet; both must prove
        // that the still-pending snapshot can no longer write resume intent.
        expect(
          yield* Effect.all(
            [quit.cancelQuitResume({ confirmationId }), quit.cancelQuitResume({ confirmationId })],
            { concurrency: "unbounded" },
          ),
        ).toEqual([{ canceled: true }, { canceled: true }]);
        yield* Deferred.succeed(releaseRead, undefined);
        expect((yield* Fiber.join(pending))._tag).toBe("Failure");
        expect(yield* readQuitResumeRecord(path)).toMatchObject({
          kind: "record",
          record: { confirmationId, canceled: true, threads: [] },
        });
        yield* claimQuitResumeRecord(path);
        // The durable startup marker and the same-process late-RPC fence have
        // distinct lifetimes. Claiming the former cannot permit the latter.
        const retry = yield* quit.prepareQuitResume(prepare).pipe(Effect.exit);
        expect(retry._tag).toBe("Failure");
        expect(yield* readQuitResumeRecord(path)).toEqual({ kind: "absent" });
        expect(dispatch).not.toHaveBeenCalled();
      }),
    );
  });

  it("returns the same receipt for one confirmation and preserves a newer independent intent", async () => {
    await run(
      Effect.gen(function* () {
        const config = yield* ServerConfig;
        const path = config.quitResumeStatePath;
        const quit = makeQuitResumeCoordinator({ recordPath: path });
        const firstInterrupt = yield* Deferred.make<void>();
        const confirmationId = "first-confirmation";
        const dispatch = vi.fn(() => Deferred.succeed(firstInterrupt, undefined));
        const prepare = {
          request: { confirmationId, threadIds: [threadId("a")], continuationPrompt: PROMPT },
          getReadModel: () => Effect.succeed({ threads: [makeRunningThread("a")] }),
          dispatch,
        };
        const first = yield* quit.prepareQuitResume(prepare);
        expect(first.recordedThreadIds).toEqual([threadId("a")]);
        const firstRecord = yield* readQuitResumeRecord(path);
        yield* Deferred.await(firstInterrupt);
        const retry = yield* quit.prepareQuitResume({
          ...prepare,
          getReadModel: () => Effect.succeed({ threads: [] }),
        });
        expect(retry).toEqual(first);
        expect(yield* readQuitResumeRecord(path)).toEqual(firstRecord);
        expect(dispatch).toHaveBeenCalledTimes(1);
        yield* quit.cancelQuitResume({ confirmationId });

        const laterConfirmationId = "newer-confirmation";
        yield* quit.prepareQuitResume({
          ...prepare,
          request: { ...prepare.request, confirmationId: laterConfirmationId },
        });
        const newerRecord = yield* readQuitResumeRecord(path);
        expect(newerRecord).toMatchObject({
          kind: "record",
          record: { confirmationId: laterConfirmationId },
        });
        expect((yield* quit.cancelQuitResume({ confirmationId }).pipe(Effect.exit))._tag).toBe(
          "Failure",
        );
        expect((yield* quit.prepareQuitResume(prepare).pipe(Effect.exit))._tag).toBe("Failure");
        expect(yield* readQuitResumeRecord(path)).toEqual(newerRecord);

        yield* quit.cancelQuitResume({ confirmationId: laterConfirmationId });
        const newerMarker = yield* readQuitResumeRecord(path);
        expect((yield* quit.cancelQuitResume({ confirmationId }).pipe(Effect.exit))._tag).toBe(
          "Failure",
        );
        expect(yield* readQuitResumeRecord(path)).toEqual(newerMarker);
      }),
    );
  });

  it("does not acknowledge plain Quit when an existing record cannot be verified", async () => {
    await run(
      Effect.gen(function* () {
        const { quitResumeStatePath: path } = yield* ServerConfig;
        const fs = yield* FileSystem.FileSystem;
        yield* fs.writeFileString(path, "{ unreadable JSON");
        const quit = makeQuitResumeCoordinator({ recordPath: path });
        const canceled = yield* quit
          .cancelQuitResume({ confirmationId: "unverified" })
          .pipe(Effect.exit);
        expect(canceled._tag).toBe("Failure");
        expect(yield* fs.readFileString(path)).toBe("{ unreadable JSON");
      }),
    );
  });

  it("keeps a cancellation marker until its own abandon sweep fires", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      await run(
        Effect.gen(function* () {
          const { quitResumeStatePath: path } = yield* ServerConfig;
          const fs = yield* FileSystem.FileSystem;
          const earlierSweepRead = yield* Deferred.make<void>();
          const markerRemoved = yield* Deferred.make<void>();
          let observeSweep = false;
          yield* Effect.gen(function* () {
            const quit = makeQuitResumeCoordinator({ recordPath: path, abandonAfter: 100 });
            const confirmationId = "abandon-sweep-owner";
            yield* quit.prepareQuitResume({
              request: { confirmationId, threadIds: [threadId("a")], continuationPrompt: PROMPT },
              getReadModel: () => Effect.succeed({ threads: [makeRunningThread("a")] }),
              dispatch: () => Effect.void,
            });
            yield* Effect.promise(() => vi.advanceTimersByTimeAsync(50));
            yield* quit.cancelQuitResume({ confirmationId });
            const marker = yield* readQuitResumeRecord(path);
            observeSweep = true;
            yield* Effect.promise(() => vi.advanceTimersByTimeAsync(50));
            yield* Deferred.await(earlierSweepRead);
            // This queued retry waits for the old sweep's read and ownership decision.
            yield* quit.cancelQuitResume({ confirmationId });
            expect(yield* readQuitResumeRecord(path)).toEqual(marker);

            yield* Effect.promise(() => vi.advanceTimersByTimeAsync(50));
            yield* Deferred.await(markerRemoved);
            expect(yield* readQuitResumeRecord(path)).toEqual({ kind: "absent" });
          }).pipe(
            Effect.provideService(FileSystem.FileSystem, {
              ...fs,
              readFileString: (file, encoding) =>
                fs
                  .readFileString(file, encoding)
                  .pipe(
                    Effect.tap(() =>
                      observeSweep && file === path
                        ? Deferred.succeed(earlierSweepRead, undefined)
                        : Effect.void,
                    ),
                  ),
              remove: (file, options) =>
                fs
                  .remove(file, options)
                  .pipe(
                    Effect.tap(() =>
                      file === path ? Deferred.succeed(markerRemoved, undefined) : Effect.void,
                    ),
                  ),
            }),
          );
        }),
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("acknowledges the durable record without waiting for best-effort interrupts", async () => {
    const result = await run(
      Effect.gen(function* () {
        const config = yield* ServerConfig;
        const interruptStarted = yield* Deferred.make<void>();
        const releaseInterrupt = yield* Deferred.make<void>();
        const interruptFinished = yield* Deferred.make<void>();
        return yield* Effect.gen(function* () {
          const quit = makeQuitResumeCoordinator({
            recordPath: config.quitResumeStatePath,
            abandonAfter: Duration.hours(1),
          });
          const prepared = yield* quit.prepareQuitResume({
            request: {
              threadIds: [threadId("a")],
              continuationPrompt: PROMPT,
            },
            getReadModel: () => Effect.succeed({ threads: [makeRunningThread("a")] }),
            dispatch: () =>
              Deferred.succeed(interruptStarted, undefined).pipe(
                Effect.andThen(Deferred.await(releaseInterrupt)),
                Effect.andThen(Deferred.succeed(interruptFinished, undefined)),
              ),
          });
          yield* Deferred.await(interruptStarted);
          const persisted = yield* readQuitResumeRecord(config.quitResumeStatePath);
          // The acknowledgement and durable record must exist while dispatch is still blocked.
          const interruptPending = !(yield* Deferred.isDone(interruptFinished));
          yield* Deferred.succeed(releaseInterrupt, undefined);
          yield* Deferred.await(interruptFinished);
          yield* clearQuitResumeRecord(config.quitResumeStatePath);
          return { prepared, persisted, interruptPending };
        }).pipe(Effect.ensuring(Deferred.succeed(releaseInterrupt, undefined)));
      }),
    );

    expect(result.prepared.recordedThreadIds).toEqual([threadId("a")]);
    expect(result.persisted.kind).toBe("record");
    if (result.persisted.kind === "record") {
      expect(result.persisted.record.threads).toEqual([
        { threadId: threadId("a"), turnId: turnId("a-turn") },
      ]);
      expect(result.persisted.record.continuationPrompt).toBe(PROMPT);
      expect(result.persisted.record.recordedAt).toBe(result.prepared.recordedAt);
    }
    expect(result.interruptPending).toBe(true);
  });
});
