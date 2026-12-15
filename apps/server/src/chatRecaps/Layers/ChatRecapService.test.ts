import {
  type ChatRecapStreamEvent,
  type OrchestrationEvent,
  type OrchestrationMessage,
  type OrchestrationThreadShell,
  ProjectId,
  ThreadId,
  TurnId,
} from "@synara/contracts";
import { Effect, Fiber, Layer, Option, Queue, Scope, Stream } from "effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import { describe, expect, it, vi } from "vitest";

import { TextGeneration, type TextGenerationShape } from "../../git/Services/TextGeneration.ts";
import {
  ProjectionSnapshotQuery,
  type ProjectionSnapshotQueryShape,
} from "../../orchestration/Services/ProjectionSnapshotQuery.ts";
import { SqlitePersistenceMemory } from "../../persistence/Layers/Sqlite.ts";
import { ServerSettingsService } from "../../serverSettings.ts";
import { chatRecapSignalOf, clipChatRecap, makeChatRecapService } from "./ChatRecapService.ts";

const THREAD = ThreadId.makeUnsafe("thread-1");
const OTHER = ThreadId.makeUnsafe("thread-2");
const PROJECT = ProjectId.makeUnsafe("project-1");

const isoAgo = (ms: number) => new Date(Date.now() - ms).toISOString();

function makeThread(id: ThreadId, turnId: string): OrchestrationThreadShell {
  const ended = isoAgo(1_000);
  return {
    id,
    projectId: PROJECT,
    title: `Chat ${id}`,
    envMode: "local",
    worktreePath: null,
    workingDirectory: null,
    archivedAt: null,
    creationSource: null,
    sidechatSourceThreadId: null,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    hasActionableProposedPlan: false,
    latestTurn: {
      turnId: TurnId.makeUnsafe(turnId),
      state: "completed",
      requestedAt: ended,
      startedAt: ended,
      completedAt: ended,
      assistantMessageId: null,
    },
    session: {
      threadId: id,
      status: "ready",
      providerName: "codex",
      runtimeMode: "full-access",
      activeTurnId: null,
      lastError: null,
      updatedAt: ended,
    },
  } as unknown as OrchestrationThreadShell;
}

const turnMessages = (turnId: string) =>
  [
    { id: `u-${turnId}`, role: "user", text: "Fix the parser", turnId, streaming: false },
    { id: `a-${turnId}`, role: "assistant", text: "Fixed it.", turnId, streaming: false },
  ] as unknown as OrchestrationMessage[];

function makeHarness(settings: { readonly inboxChatRecapsEnabled?: boolean } = {}) {
  const threads = new Map<ThreadId, OrchestrationThreadShell>([
    [THREAD, makeThread(THREAD, "turn-1")],
    [OTHER, makeThread(OTHER, "turn-1")],
  ]);
  const snapshotQuery = {
    getThreadShellById: (id: ThreadId) => Effect.sync(() => Option.fromNullishOr(threads.get(id))),
    getThreadMentionContextById: (id: ThreadId) =>
      Effect.sync(() => {
        const thread = threads.get(id);
        return thread
          ? Option.some({
              id,
              title: thread.title,
              modelSelection: thread.modelSelection,
              messages: turnMessages(thread.latestTurn!.turnId),
              totalMessageCount: 2,
            })
          : Option.none();
      }),
    getProjectShellById: () =>
      Effect.succeed(Option.some({ id: PROJECT, workspaceRoot: "/tmp/project-1" })),
  } as unknown as ProjectionSnapshotQueryShape;
  const generateThreadRecap = vi.fn<TextGenerationShape["generateThreadRecap"]>((input) =>
    Effect.succeed({ recap: `Recap of ${input.newMaterial.split("\n")[0]}` }),
  );
  const layer = Layer.mergeAll(
    Layer.succeed(ProjectionSnapshotQuery, snapshotQuery),
    Layer.succeed(TextGeneration, { generateThreadRecap } as unknown as TextGenerationShape),
    ServerSettingsService.layerTest(settings),
  ).pipe(Layer.provideMerge(SqlitePersistenceMemory));
  const run = <A, E>(
    body: (
      service: Effect.Success<ReturnType<typeof makeChatRecapService>>,
    ) => Effect.Effect<A, E, Scope.Scope>,
    options: Omit<NonNullable<Parameters<typeof makeChatRecapService>[0]>, "debounceMs"> = {},
  ) =>
    Effect.runPromise(
      makeChatRecapService({ ...options, enabled: options.enabled ?? true, debounceMs: 0 }).pipe(
        Effect.flatMap(body),
        Effect.provide(layer),
        Effect.scoped,
      ),
    );
  return { threads, generateThreadRecap, run, layer };
}

/** The stream's events after its snapshot, `count` of them. */
const nextEvents = (
  queue: Queue.Dequeue<ChatRecapStreamEvent, unknown>,
  count: number,
): Effect.Effect<ChatRecapStreamEvent[], unknown> =>
  Effect.gen(function* () {
    const out: ChatRecapStreamEvent[] = [];
    while (out.length < count) out.push(yield* Queue.take(queue));
    return out;
  });

describe("ChatRecapService", () => {
  it("writes one recap per finished turn, then lists, streams and marks them read", async () => {
    const harness = makeHarness();
    await harness.run((service) =>
      Effect.gen(function* () {
        const queue = yield* Queue.unbounded<ChatRecapStreamEvent, unknown>();
        yield* service.streamEvents().pipe(Stream.runIntoQueue(queue), Effect.forkScoped);
        const [snapshot] = yield* nextEvents(queue, 1);
        expect(snapshot).toMatchObject({ type: "snapshot", recaps: [], unreadCount: 0 });

        yield* service.noteTurnEnded({
          threadId: THREAD,
          changedFiles: {
            turnId: "turn-1" as TurnId,
            paths: ["src/parser.ts", "src/parser.ts", "a.ts"],
          },
        });
        const [added] = yield* nextEvents(queue, 1);
        expect(added).toMatchObject({
          type: "recap-added",
          unreadCount: 1,
          recap: {
            threadId: THREAD,
            projectId: PROJECT,
            turnId: "turn-1",
            outcome: "completed",
            recap: "Recap of Thread: Chat thread-1",
            needsYou: false,
            filesChanged: 2,
            durationMs: 0,
            readAt: null,
          },
        });
        expect(harness.generateThreadRecap).toHaveBeenCalledWith(
          expect.objectContaining({
            cwd: "/tmp/project-1",
            currentState: expect.stringContaining("Latest changed files: src/parser.ts"),
          }),
        );

        // The same turn again writes nothing; the next turn sends another message.
        yield* service.noteTurnEnded({ threadId: THREAD });
        harness.threads.set(THREAD, makeThread(THREAD, "turn-2"));
        yield* service.noteTurnEnded({ threadId: THREAD });
        const [second] = yield* nextEvents(queue, 1);
        expect(second).toMatchObject({
          type: "recap-added",
          recap: { turnId: "turn-2" },
          unreadCount: 2,
        });
        expect(harness.generateThreadRecap).toHaveBeenCalledTimes(2);
        // Each message covers its own turn: no earlier recap to keep.
        expect(harness.generateThreadRecap.mock.calls[1]?.[0].previousRecap).toBeUndefined();

        yield* service.noteTurnEnded({ threadId: OTHER });
        yield* nextEvents(queue, 1);
        const page = yield* service.list({ limit: 2 });
        expect(page.recaps).toHaveLength(2);
        expect(page.unreadCount).toBe(3);
        expect(page.nextCursor).not.toBeNull();
        const rest = yield* service.list({ before: page.nextCursor!, limit: 2 });
        expect(rest.recaps).toHaveLength(1);
        expect(rest.nextCursor).toBeNull();
        const all = [...page.recaps, ...rest.recaps];
        expect(new Set(all.map((recap) => recap.id)).size).toBe(3);
        // Newest first.
        expect(all.map((recap) => recap.createdAt)).toEqual(
          all
            .map((recap) => recap.createdAt)
            .toSorted()
            .toReversed(),
        );

        // Reading a chat reads all its messages.
        const read = yield* service.markRead({ threadIds: [THREAD] });
        expect(read).toMatchObject({ threadIds: [THREAD], unreadCount: 1 });
        expect(yield* nextEvents(queue, 1)).toMatchObject([
          { type: "recaps-read", threadIds: [THREAD], unreadCount: 1 },
        ]);
        // Marking a read recap again changes nothing and publishes nothing.
        expect(yield* service.markRead({ threadIds: [THREAD] })).toMatchObject({
          threadIds: [],
          unreadCount: 1,
        });
        expect(yield* service.markAllRead()).toMatchObject({
          threadIds: [OTHER],
          unreadCount: 0,
        });
        expect(yield* nextEvents(queue, 1)).toMatchObject([
          { type: "recaps-read", threadIds: [OTHER], unreadCount: 0 },
        ]);

        yield* service.removeThread(OTHER);
        expect(yield* nextEvents(queue, 1)).toMatchObject([
          { type: "thread-recaps-removed", threadId: OTHER, unreadCount: 0 },
        ]);
        expect((yield* service.list({})).recaps.map((recap) => recap.threadId)).toEqual([
          THREAD,
          THREAD,
        ]);
      }),
    );
  });

  it("writes nothing while the setting is off", async () => {
    const harness = makeHarness({ inboxChatRecapsEnabled: false });
    await harness.run((service) =>
      Effect.gen(function* () {
        yield* service.noteTurnEnded({ threadId: THREAD });
        yield* Effect.sleep("20 millis");
        expect((yield* service.list({})).recaps).toEqual([]);
        expect(harness.generateThreadRecap).not.toHaveBeenCalled();
      }),
    );
  });

  it("refuses every read on a host with the feature off", async () => {
    const harness = makeHarness();
    const error = await harness
      .run((service) => service.list({}), { enabled: false })
      .catch((cause: unknown) => cause);
    expect(error).toMatchObject({ code: "unavailable" });
    await harness.run(
      (service) =>
        Effect.gen(function* () {
          yield* service.noteTurnEnded({ threadId: THREAD });
          yield* Effect.sleep("20 millis");
          expect(harness.generateThreadRecap).not.toHaveBeenCalled();
        }),
      { enabled: false },
    );
  });

  it("without Alto writes nothing and refuses every read", async () => {
    const harness = makeHarness();
    const noAlto = { access: Effect.succeed("not-subscribed" as const) };
    const error = await harness
      .run((service) => service.list({}), noAlto)
      .catch((cause: unknown) => cause);
    expect(error).toMatchObject({ code: "subscription-required" });
    await harness.run(
      (service) =>
        Effect.gen(function* () {
          yield* service.noteTurnEnded({ threadId: THREAD });
          yield* Effect.sleep("20 millis");
          expect(harness.generateThreadRecap).not.toHaveBeenCalled();
        }),
      noAlto,
    );
  });

  it("ends an open stream once Alto access is gone", async () => {
    const harness = makeHarness();
    let revoke: (() => void) | undefined;
    const error = await harness.run(
      (service) =>
        Effect.gen(function* () {
          const fiber = yield* service.streamEvents().pipe(Stream.runDrain, Effect.forkScoped);
          yield* Effect.sleep("20 millis");
          revoke?.();
          return yield* Fiber.join(fiber).pipe(Effect.flip);
        }),
      {
        onAccessRevoked: (listener) => {
          revoke = listener;
          return () => {
            revoke = undefined;
          };
        },
      },
    );
    // A revocation signal without an authoritative plan must not request payment.
    expect(error).toMatchObject({ code: "billing-unavailable" });
  });
});

describe("chatRecapSignalOf", () => {
  const event = (type: string, payload: unknown) => ({ type, payload }) as OrchestrationEvent;

  it("reads a settled session, a finished diff and a removed chat", () => {
    const session = { status: "ready", activeTurnId: null };
    expect(chatRecapSignalOf(event("thread.session-set", { threadId: THREAD, session }))).toEqual({
      type: "ended",
      threadId: THREAD,
    });
    expect(
      chatRecapSignalOf(
        event("thread.session-set", {
          threadId: THREAD,
          session: { status: "running", activeTurnId: "turn-1" },
        }),
      ),
    ).toBeNull();
    expect(
      chatRecapSignalOf(
        event("thread.turn-diff-completed", {
          threadId: THREAD,
          turnId: "turn-1",
          files: [{ path: "a.ts" }],
        }),
      ),
    ).toEqual({
      type: "ended",
      threadId: THREAD,
      changedFiles: { turnId: "turn-1", paths: ["a.ts"] },
    });
    expect(chatRecapSignalOf(event("thread.archived", { threadId: THREAD }))).toEqual({
      type: "removed",
      threadId: THREAD,
    });
    expect(chatRecapSignalOf(event("thread.message-sent", { threadId: THREAD }))).toBeNull();
  });
});

describe("ChatRecapService startup cleanup", () => {
  it("drops recaps whose chat was deleted or archived while the server was down", async () => {
    const harness = makeHarness();
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const at = "2026-12-07T09:00:00.000Z";
        // Four messages written in the same millisecond.
        for (const threadId of ["live", "deleted", "archived", "missing"]) {
          yield* sql`
            INSERT INTO inbox_chat_recaps (
              recap_id, thread_id, project_id, turn_id, outcome, recap, needs_you, created_at
            )
            VALUES (
              ${`recap-${threadId}`}, ${threadId}, 'project-1', 'turn-1', 'completed', 'Done.', 0,
              ${at}
            )
          `;
        }
        // No chats at all (a projection being rebuilt): nothing is dropped.
        const before = yield* makeChatRecapService({ enabled: true, debounceMs: 0 });
        const pages: string[][] = [];
        let cursor: Parameters<typeof before.list>[0]["before"];
        do {
          const page = yield* before.list({ limit: 1, ...(cursor ? { before: cursor } : {}) });
          pages.push(page.recaps.map((recap) => recap.id));
          cursor = page.nextCursor ?? undefined;
        } while (cursor);

        for (const [threadId, deletedAt, archivedAt] of [
          ["live", null, null],
          ["deleted", at, null],
          ["archived", null, at],
        ] as const) {
          yield* sql`
            INSERT INTO projection_threads (
              thread_id, project_id, title, model_selection_json, runtime_mode, interaction_mode,
              env_mode, created_at, updated_at, deleted_at, archived_at
            )
            VALUES (
              ${threadId}, 'project-1', 'Chat', '{"provider":"codex","model":"gpt-5-codex"}',
              'full-access', 'default', 'local', ${at}, ${at}, ${deletedAt}, ${archivedAt}
            )
          `;
        }
        const after = yield* makeChatRecapService({ enabled: true, debounceMs: 0 });
        return { pages, listed: yield* after.list({}) };
      }).pipe(Effect.provide(harness.layer), Effect.scoped),
    );
    // Paged one by one through the tie, each message exactly once.
    expect(result.pages).toEqual([
      ["recap-missing"],
      ["recap-live"],
      ["recap-deleted"],
      ["recap-archived"],
    ]);
    expect(result.listed.recaps.map((recap) => recap.threadId)).toEqual(["live"]);
    expect(result.listed.unreadCount).toBe(1);
  });
});

describe("clipChatRecap", () => {
  it("keeps one trimmed line within the contract's cap", () => {
    expect(clipChatRecap("  Fixed\n the   parser. ")).toBe("Fixed the parser.");
    expect(clipChatRecap("x".repeat(500))).toHaveLength(400);
  });
});
