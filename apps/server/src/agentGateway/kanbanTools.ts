import {
  THREAD_GOAL_MAX_CHARS,
  THREAD_NOTES_MAX_CHARS,
  type OrchestrationThreadShell,
  type TurnDispatchMode,
  SynaraCreateThreadsInput,
  SynaraCreateThreadsResult,
} from "@synara/contracts";
import {
  deriveKanbanColumnV2,
  deriveKanbanAttention,
  KANBAN_COLUMN_V2_LABELS,
  type KanbanAttentionFlag,
  type KanbanColumnV2Key,
  type KanbanThreadDerivationInput,
} from "@synara/shared/kanban";
import { Effect, Option, Schema } from "effect";

import {
  isOrdinaryProjectRow,
  threadHasInFlightTurn,
  type SpaceAssignmentWorkspacePaths,
} from "../orchestration/commandInvariants.ts";
import type { ProjectionSnapshotQueryShape } from "../orchestration/Services/ProjectionSnapshotQuery.ts";
import type { GatewayCreationContext } from "./creationCoordinator.ts";
import { mcpToolResultError, mcpToolResultJson, type McpToolCallResult } from "./protocol.ts";
import {
  buildModelSelection,
  decodeCreateThreadsInput,
  errorText,
  readStringArg,
  ToolInputError,
} from "./toolInput.ts";
import {
  GatewayToolError,
  gatewayToolErrorResult,
  READ_ONLY_TOOL_ANNOTATIONS,
  type ToolEntry,
  type ToolContext,
} from "./toolRuntime.ts";
import { summarizeThreadShell } from "./threadSummary.ts";

function toKanbanThreadDerivationInput(
  thread: OrchestrationThreadShell,
): KanbanThreadDerivationInput {
  const updatedAtMs = Date.parse(thread.updatedAt ?? "");
  const { latestTurn, session } = thread;
  return {
    latestTurn: latestTurn
      ? {
          state: latestTurn.state,
          startedAt: latestTurn.startedAt,
          completedAt: latestTurn.completedAt,
        }
      : null,
    session: session
      ? {
          status: session.status,
          updatedAt: session.updatedAt,
          lastError: session.lastError ?? null,
        }
      : null,
    threadUpdatedAt: thread.updatedAt ?? null,
    lastActivityTimestampMs: Number.isFinite(updatedAtMs) ? updatedAtMs : null,
    hasPendingApprovals: thread.hasPendingApprovals ?? false,
    hasPendingUserInput: thread.hasPendingUserInput ?? false,
  };
}

interface ReadKanbanCard {
  threadId: string;
  title: string;
  provider: string;
  model: string;
  branch: string | null;
  worktreePath: string | null;
  lastKnownPr: {
    number: number;
    title: string;
    url: string;
    baseBranch: string;
    headBranch: string;
    state: "open" | "closed" | "merged";
  } | null;
  summary: ReturnType<typeof summarizeThreadShell>;
  attention: KanbanAttentionFlag[];
  column: KanbanColumnV2Key;
}

/** Cap cards per response: tens of thousands of threads would hydrate into one multi-MB JSON blob; the read reports truncated: true instead. */
const MAX_CARDS_PER_BOARD = 500;
const MAX_KANBAN_TITLE_CHARS = 256;
const MAX_KANBAN_TEXT_CHARS = THREAD_GOAL_MAX_CHARS;
/** description persists as thread notes, so validate against the notes cap, or the arg check passes and the meta update then fails partway. */
const MAX_KANBAN_NOTES_CHARS = THREAD_NOTES_MAX_CHARS;

function deriveCard(
  thread: OrchestrationThreadShell,
  now: number,
  callerThreadId: string,
): ReadKanbanCard {
  const pr = thread.lastKnownPr ?? null;
  const input = toKanbanThreadDerivationInput(thread);
  return {
    threadId: thread.id,
    title: thread.title,
    provider: thread.modelSelection.provider,
    model: thread.modelSelection.model,
    branch: thread.branch,
    worktreePath: thread.worktreePath,
    lastKnownPr: pr,
    summary: summarizeThreadShell(thread, callerThreadId),
    attention: deriveKanbanAttention(input, {
      now,
      needsReview: pr !== null && pr.state === "open",
    }),
    column: deriveKanbanColumnV2(input, { now }),
  };
}

export interface KanbanGatewayHelpers {
  readonly requireThreadShell: (
    threadId: string,
  ) => Effect.Effect<OrchestrationThreadShell, unknown, never>;
  readonly assertCallerMayDriveThread: (
    caller: OrchestrationThreadShell,
    target: OrchestrationThreadShell,
  ) => Effect.Effect<void, unknown, never>;
  readonly runCreateThreads: (
    input: typeof SynaraCreateThreadsInput.Type,
    context: GatewayCreationContext,
  ) => Effect.Effect<McpToolCallResult, never, never>;
  readonly startTurn: (input: {
    threadId: string;
    message: string;
    dispatchMode: TurnDispatchMode;
    runtimeMode: OrchestrationThreadShell["runtimeMode"];
    interactionMode: OrchestrationThreadShell["interactionMode"];
  }) => Effect.Effect<unknown, unknown, never>;
  readonly interruptTurn: (input: {
    threadId: string;
  }) => Effect.Effect<{ sequence: number }, unknown>;
  readonly createDraftThread?: (input: {
    title: string;
    projectId: string;
    modelSelection: OrchestrationThreadShell["modelSelection"];
    runtimeMode: OrchestrationThreadShell["runtimeMode"];
    interactionMode: OrchestrationThreadShell["interactionMode"];
    sourceThreadId: string;
    sourceTurnId: string | null;
  }) => Effect.Effect<{ threadId: string }, unknown, never>;
  readonly updateThreadMeta?: (input: {
    threadId: string;
    title?: string | undefined;
    notes?: string | undefined;
    goal?: string | undefined;
  }) => Effect.Effect<void, unknown, never>;
  readonly deleteThread?: (input: { threadId: string }) => Effect.Effect<void, unknown, never>;
}

export interface KanbanToolsInput {
  readonly snapshotQuery: ProjectionSnapshotQueryShape;
  readonly workspacePaths: SpaceAssignmentWorkspacePaths;
  readonly helpers: KanbanGatewayHelpers;
  readonly now?: () => number;
}

const catchToolError = (error: unknown): Effect.Effect<McpToolCallResult> =>
  Effect.succeed(
    error instanceof GatewayToolError
      ? gatewayToolErrorResult(error)
      : mcpToolResultError(errorText(error)),
  );

function checkTextLength(name: string, value: string, maxLength: number) {
  if (value.length > maxLength) {
    return Effect.fail(
      new ToolInputError(`Argument "${name}" must be at most ${maxLength} characters.`),
    );
  }
  return Effect.void;
}

const auditArg = (args: Record<string, unknown>, key: string): string | undefined => {
  const value = args[key];
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
};

export function makeAgentGatewayKanbanTools(input: KanbanToolsInput): ReadonlyArray<ToolEntry> {
  const { snapshotQuery, workspacePaths, helpers } = input;
  const now = input.now ?? (() => Date.now());
  const {
    requireThreadShell,
    assertCallerMayDriveThread,
    runCreateThreads,
    startTurn,
    interruptTurn,
    createDraftThread,
    updateThreadMeta,
    deleteThread,
  } = helpers;

  const MAX_CONCURRENT_KANBAN_WRITES_PER_CALLER = 4;
  const inFlightWriteCounts = new Map<string, number>();
  // Thread-keyed writes guard the shared card globally; request-keyed creates stay per-caller (requestId is its idempotency scope).
  const inFlightThreadWriteKeys = new Set<string>();
  const inFlightRequestWriteKeys = new Map<string, Set<string>>();

  const threadInFlightKey = (args: Record<string, unknown>): string | null => {
    const value = args.threadId;
    return typeof value === "string" && value.trim().length > 0 ? `thread:${value.trim()}` : null;
  };

  const requestInFlightKey = (args: Record<string, unknown>): string | null => {
    const value = args.requestId;
    return typeof value === "string" && value.trim().length > 0 ? `request:${value.trim()}` : null;
  };

  function withKanbanToolAudit(
    toolName: string,
    run: (args: Record<string, unknown>, context: ToolContext) => Effect.Effect<McpToolCallResult>,
  ): (args: Record<string, unknown>, context: ToolContext) => Effect.Effect<McpToolCallResult> {
    return (args, context) =>
      run(args, context).pipe(
        Effect.tap((result) => {
          const textContent = result.content[0];
          const payload = textContent?.type === "text" ? textContent.text : "";
          const truncated = payload.includes('"truncated":true');
          const outcome = result.isError ? "error" : truncated ? "truncated" : "ok";
          const threadId = auditArg(args, "threadId");
          const target = auditArg(args, "target");
          const projectId = auditArg(args, "projectId");
          const requestId = auditArg(args, "requestId");
          return Effect.logInfo("agent_gateway.kanban_tool", {
            tool: toolName,
            callerSessionKey: context.callerSessionKey,
            callerThreadId: context.callerThreadId,
            outcome,
            ...(threadId !== undefined ? { threadId } : {}),
            ...(target !== undefined ? { target } : {}),
            ...(projectId !== undefined ? { projectId } : {}),
            ...(requestId !== undefined ? { requestId } : {}),
          });
        }),
        Effect.tapDefect((defect) =>
          Effect.logInfo("agent_gateway.kanban_tool", {
            tool: toolName,
            callerSessionKey: context.callerSessionKey,
            callerThreadId: context.callerThreadId,
            outcome: "invalid-args",
            error: errorText(defect),
          }),
        ),
      );
  }

  function withKanbanWriteConcurrencyGuard(
    run: (args: Record<string, unknown>, context: ToolContext) => Effect.Effect<McpToolCallResult>,
    readInFlightKey: (args: Record<string, unknown>) => string | null,
  ): (args: Record<string, unknown>, context: ToolContext) => Effect.Effect<McpToolCallResult> {
    return (args, context) =>
      Effect.gen(function* () {
        const sessionKey = context.callerSessionKey;
        const inFlightKey = readInFlightKey(args);
        const threadScoped = inFlightKey !== null && inFlightKey.startsWith("thread:");
        const keyInFlight =
          inFlightKey !== null &&
          (threadScoped
            ? inFlightThreadWriteKeys.has(inFlightKey)
            : (inFlightRequestWriteKeys.get(sessionKey)?.has(inFlightKey) ?? false));
        if (keyInFlight) {
          return mcpToolResultError(
            threadScoped
              ? `Kanban write for "${inFlightKey}" is already in flight; wait for it to settle instead of dispatching twice.`
              : `Kanban write for "${inFlightKey}" is already in flight from this session; wait for it to settle instead of dispatching twice.`,
          );
        }
        const active = inFlightWriteCounts.get(sessionKey) ?? 0;
        if (active >= MAX_CONCURRENT_KANBAN_WRITES_PER_CALLER) {
          return mcpToolResultError(
            `Too many concurrent kanban write calls (${active}) from this session; wait for in-flight create/move calls to settle.`,
          );
        }
        inFlightWriteCounts.set(sessionKey, active + 1);
        if (inFlightKey !== null) {
          if (threadScoped) {
            inFlightThreadWriteKeys.add(inFlightKey);
          } else {
            const owned = inFlightRequestWriteKeys.get(sessionKey) ?? new Set<string>();
            owned.add(inFlightKey);
            inFlightRequestWriteKeys.set(sessionKey, owned);
          }
        }
        return yield* run(args, context).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              const next = (inFlightWriteCounts.get(sessionKey) ?? 1) - 1;
              if (next <= 0) inFlightWriteCounts.delete(sessionKey);
              else inFlightWriteCounts.set(sessionKey, next);
              if (inFlightKey !== null) {
                if (threadScoped) {
                  inFlightThreadWriteKeys.delete(inFlightKey);
                } else {
                  const owned = inFlightRequestWriteKeys.get(sessionKey);
                  if (owned) {
                    owned.delete(inFlightKey);
                    if (owned.size === 0) inFlightRequestWriteKeys.delete(sessionKey);
                  }
                }
              }
            }),
          ),
        );
      });
  }

  const requireKanbanWriteAuthority = (context: ToolContext) =>
    Effect.gen(function* () {
      if (!context.callerCapabilities.has("thread:write")) {
        return yield* Effect.fail(
          new ToolInputError("This provider session is not authorized for thread:write."),
        );
      }
      yield* context.assertCallerTurnActive();
    });

  const requireDrivableKanbanCard = (
    caller: OrchestrationThreadShell,
    threadId: string,
  ): Effect.Effect<OrchestrationThreadShell, ToolInputError> =>
    Effect.gen(function* () {
      const card = yield* requireThreadShell(threadId).pipe(
        Effect.mapError((error) => new ToolInputError(errorText(error))),
      );
      if (card.projectId !== caller.projectId) {
        return yield* Effect.fail(
          new ToolInputError(
            `Thread "${threadId}" is in a different project. Only your own project "${caller.projectId}" can be driven.`,
          ),
        );
      }
      yield* assertCallerMayDriveThread(caller, card).pipe(
        Effect.mapError((error) => new ToolInputError(errorText(error))),
      );
      yield* requireOrdinaryKanbanProject(
        card.projectId,
        `Thread "${threadId}" is in a container project with no Kanban board.`,
      );
      if ((card.archivedAt ?? null) !== null) {
        return yield* Effect.fail(
          new ToolInputError(`Thread "${threadId}" is archived and has no board card.`),
        );
      }
      return card;
    });

  const requireOrdinaryKanbanProject = (
    projectId: OrchestrationThreadShell["projectId"],
    deniedMessage: string,
  ): Effect.Effect<void, ToolInputError> =>
    Effect.gen(function* () {
      const snapshot = yield* snapshotQuery
        .getShellSnapshot()
        .pipe(Effect.mapError((error) => new ToolInputError(errorText(error))));
      const project = snapshot.projects.find((candidate) => candidate.id === projectId);
      if (
        project === undefined ||
        !isOrdinaryProjectRow({
          projectKind: project.kind,
          projectTitle: project.title,
          projectWorkspaceRoot: project.workspaceRoot,
          workspacePaths,
        })
      ) {
        return yield* Effect.fail(new ToolInputError(deniedMessage));
      }
    });

  const readBoard: ToolEntry = {
    requiredCapability: "thread:read",
    definition: {
      name: "synara_read_kanban_board",
      description:
        "Read the durable Kanban board: projects and their columns (Draft, In Progress, Awaiting you, Done), each card with provider/model, branch/worktree, PR state, a thread summary, and its attention flags. Column and attention derive from the same shared model as the Synara board UI, so a card's column here matches what the board renders; client-only draft/optimistic overlays the UI shows are not included. Attention flags are awaiting-approval, awaiting-input, failed, stuck, needs-review — an Awaiting-you card is waiting on the human (approval or input) and cannot be moved by synara_move_kanban_card.",
      inputSchema: {
        type: "object",
        properties: {
          projectId: {
            type: "string",
            description: "Only this project (any by default).",
          },
        },
        additionalProperties: false,
      },
      annotations: {
        title: "Read the Synara kanban board",
        ...READ_ONLY_TOOL_ANNOTATIONS,
      },
    },
    handler: withKanbanToolAudit("synara_read_kanban_board", (args, context) =>
      Effect.gen(function* () {
        const callerShell = yield* requireThreadShell(context.callerThreadId).pipe(
          Effect.mapError((error) => new ToolInputError(errorText(error))),
        );
        const requestedProjectId = readStringArg(args, "projectId");
        const callerProjectId = String(callerShell.projectId);
        if (requestedProjectId !== undefined && requestedProjectId !== callerProjectId) {
          return yield* Effect.fail(
            new ToolInputError(
              `Cannot read board for project "${requestedProjectId}"; use the caller's project "${callerProjectId}".`,
            ),
          );
        }
        const projectId = requestedProjectId ?? callerProjectId;
        const snapshot = yield* snapshotQuery
          .getShellSnapshot()
          .pipe(Effect.mapError((error) => new ToolInputError(errorText(error))));
        const at = now();
        let emittedCardCount = 0;
        let truncated = false;
        const visibleProjects = snapshot.projects
          .filter((project) => (projectId ? project.id === projectId : true))
          .filter((project) =>
            isOrdinaryProjectRow({
              projectKind: project.kind,
              projectTitle: project.title,
              projectWorkspaceRoot: project.workspaceRoot,
              workspacePaths,
            }),
          );
        const projects: Array<{
          projectId: string;
          name: string;
          columns: Array<{
            key: KanbanColumnV2Key;
            label: string;
            cards: ReadKanbanCard[];
          }>;
        }> = [];
        for (const project of visibleProjects) {
          const cardsBeforeProject = emittedCardCount;
          if (truncated) break;
          const columnBuckets: Record<KanbanColumnV2Key, ReadKanbanCard[]> = {
            draft: [],
            inProgress: [],
            awaitingYou: [],
            done: [],
          };
          for (const thread of snapshot.threads) {
            if (thread.projectId !== project.id || (thread.archivedAt ?? null) !== null) continue;
            if (emittedCardCount >= MAX_CARDS_PER_BOARD) {
              truncated = true;
              break;
            }
            const card = deriveCard(thread, at, context.callerThreadId);
            columnBuckets[card.column].push(card);
            emittedCardCount += 1;
          }
          if (truncated && emittedCardCount === cardsBeforeProject) break;
          for (const bucket of Object.values(columnBuckets)) {
            bucket.sort((a, b) => (a.summary.updatedAt < b.summary.updatedAt ? 1 : -1));
          }
          projects.push({
            projectId: project.id,
            name: project.title,
            columns: (["draft", "inProgress", "awaitingYou", "done"] as const).map((key) => ({
              key,
              label: KANBAN_COLUMN_V2_LABELS[key],
              cards: columnBuckets[key],
            })),
          });
        }
        return mcpToolResultJson({
          projects,
          asOf: new Date(at).toISOString(),
          callerThreadId: context.callerThreadId,
          truncated,
          ...(truncated
            ? {
                truncatedReason: `Board read capped at ${MAX_CARDS_PER_BOARD} cards; use synara_read_kanban_card for a single thread.`,
              }
            : {}),
        });
      }).pipe(Effect.catch(catchToolError)),
    ),
  };

  const readCard: ToolEntry = {
    requiredCapability: "thread:read",
    definition: {
      name: "synara_read_kanban_card",
      description:
        "Read a single Kanban card by thread id: its column (Draft, In Progress, Awaiting you, Done), provider/model, branch/worktree, PR state, thread summary, and attention flags. Bounded and cheap — reads one thread shell rather than the whole board, so prefer it to check a single card's state without loading synara_read_kanban_board. Column and attention derive from the same shared model as the board UI.",
      inputSchema: {
        type: "object",
        properties: {
          threadId: {
            type: "string",
            description: "Thread id of the card to read.",
          },
        },
        required: ["threadId"],
        additionalProperties: false,
      },
      annotations: {
        title: "Read a Synara kanban card",
        ...READ_ONLY_TOOL_ANNOTATIONS,
      },
    },
    handler: withKanbanToolAudit("synara_read_kanban_card", (args, context) =>
      Effect.gen(function* () {
        const threadId = readStringArg(args, "threadId", { required: true })!;
        const callerShell = yield* requireThreadShell(context.callerThreadId).pipe(
          Effect.mapError((error) => new ToolInputError(errorText(error))),
        );
        const thread = yield* requireThreadShell(threadId).pipe(
          Effect.mapError((error) => new ToolInputError(errorText(error))),
        );
        if (thread.projectId !== callerShell.projectId) {
          return yield* Effect.fail(
            new ToolInputError(
              `Thread "${threadId}" is in a different project. Use synara_read_kanban_board for your own project "${callerShell.projectId}".`,
            ),
          );
        }
        yield* requireOrdinaryKanbanProject(
          thread.projectId,
          `Thread "${threadId}" is not in an ordinary project and has no Kanban card.`,
        );
        if ((thread.archivedAt ?? null) !== null) {
          return yield* Effect.fail(
            new ToolInputError(`Thread "${threadId}" is archived and has no board card.`),
          );
        }
        const card = deriveCard(thread, now(), context.callerThreadId);
        return mcpToolResultJson({
          card,
          asOf: new Date(now()).toISOString(),
          callerThreadId: context.callerThreadId,
        });
      }).pipe(Effect.catch(catchToolError)),
    ),
  };

  const createTask: ToolEntry = {
    requiredCapability: "thread:write",
    requiresActiveTurn: true,
    definition: {
      name: "synara_create_kanban_task",
      description:
        "Create a Kanban task from a title and optional description/prompt: starts a new Synara thread and immediately starts a turn, so the card renders In Progress while the turn is live. Reuse the returned threadId with synara_read_thread or synara_move_kanban_card. requestId is required and retries with the same requestId replay exactly-once.",
      inputSchema: {
        type: "object",
        properties: {
          title: {
            type: "string",
            maxLength: MAX_KANBAN_TITLE_CHARS,
            description: "Task title.",
          },
          description: {
            type: "string",
            maxLength: MAX_KANBAN_TEXT_CHARS,
            description: "Optional task description; used as the first-turn prompt.",
          },
          projectId: {
            type: "string",
            description: "Project to attach the task to.",
          },
          model: {
            type: "string",
            description: "Model slug override (defaults to caller).",
          },
          requestId: {
            type: "string",
            maxLength: 256,
            description: "Idempotency key.",
          },
        },
        required: ["title", "requestId"],
        additionalProperties: false,
      },
      annotations: {
        title: "Create a Kanban task",
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    handler: withKanbanToolAudit(
      "synara_create_kanban_task",
      withKanbanWriteConcurrencyGuard(
        (args, context) =>
          Effect.suspend(() =>
            Effect.gen(function* () {
              yield* requireKanbanWriteAuthority(context);
              const caller = context.callerThreadId;
              const title = readStringArg(args, "title", { required: true })!;
              const description = readStringArg(args, "description");
              yield* checkTextLength("title", title, MAX_KANBAN_TITLE_CHARS);
              if (description !== undefined) {
                yield* checkTextLength("description", description, MAX_KANBAN_TEXT_CHARS);
              }
              const projectId = readStringArg(args, "projectId");
              const model = readStringArg(args, "model");
              const requestId = readStringArg(args, "requestId", {
                required: true,
              })!;
              const callerShell = yield* requireThreadShell(caller).pipe(
                Effect.mapError((error) => new ToolInputError(errorText(error))),
              );
              if (projectId !== undefined && projectId !== String(callerShell.projectId)) {
                return yield* Effect.fail(
                  new ToolInputError(
                    `Cannot create a task in project "${projectId}"; use the caller's own project "${callerShell.projectId}".`,
                  ),
                );
              }
              yield* requireOrdinaryKanbanProject(
                callerShell.projectId,
                `Cannot create a Kanban task from project "${callerShell.projectId}" — container projects have no board.`,
              );
              const spec: Record<string, unknown> = {
                title,
                prompt: description ?? title,
                target: buildModelSelection(
                  context.callerProvider,
                  model,
                  callerShell.modelSelection,
                ),
                projectId: String(callerShell.projectId),
              };
              const result = yield* runCreateThreads(
                decodeCreateThreadsInput({
                  requestId,
                  resumeCreatorOnComplete: false,
                  threads: [spec],
                }),
                {
                  kind: "provider-session",
                  callerThreadId: caller,
                  callerTurnId: context.callerTurnId,
                  assertAuthority: context.assertCallerTurnActive,
                },
              );
              if (result.isError) return result;
              const content = result.content[0];
              if (content?.type !== "text") {
                return yield* Effect.fail(
                  new GatewayToolError(
                    "operation_failed",
                    "synara_create_kanban_task received no JSON payload from the creation saga; the operation may have succeeded — retry with the same requestId (it replays exactly-once) or check the board.",
                  ),
                );
              }
              const batch = yield* Effect.try({
                try: () =>
                  Schema.decodeUnknownSync(SynaraCreateThreadsResult)(JSON.parse(content.text)),
                catch: (error) =>
                  new GatewayToolError(
                    "operation_failed",
                    "synara_create_kanban_task could not decode the creation saga result as SynaraCreateThreadsResult; the operation may have succeeded — retry with the same requestId (it replays exactly-once) or check the board.",
                    { reason: errorText(error) },
                  ),
              });
              const createdThreadId = batch.threads[0]?.threadId ?? batch.threadIds[0];
              if (!createdThreadId) return result;
              const threadShell = yield* requireThreadShell(createdThreadId).pipe(Effect.option);
              let createdCard: {
                threadId: string;
                title: string;
                column: KanbanColumnV2Key;
                attention: KanbanAttentionFlag[];
              };
              if (Option.isSome(threadShell)) {
                const thread = threadShell.value;
                const cardView = deriveCard(thread, now(), context.callerThreadId);
                createdCard = {
                  threadId: thread.id,
                  title: thread.title,
                  column: cardView.column,
                  attention: cardView.attention,
                };
              } else {
                createdCard = {
                  threadId: createdThreadId,
                  title,
                  column: "inProgress" as const,
                  attention: [],
                };
              }
              return mcpToolResultJson({
                operationId: batch.operationId,
                threadId: createdThreadId,
                title: createdCard.title,
                status: "task_dispatched",
                card: {
                  threadId: createdCard.threadId,
                  title: createdCard.title,
                  column: createdCard.column,
                  attention: createdCard.attention,
                },
              });
            }).pipe(Effect.catch(catchToolError)),
          ),
        requestInFlightKey,
      ),
    ),
  };

  const moveCard: ToolEntry = {
    requiredCapability: "thread:write",
    requiresActiveTurn: true,
    definition: {
      name: "synara_move_kanban_card",
      description:
        'Move a Kanban card between the actionable columns. target "inProgress" starts (or resumes) work on the thread, optionally with a message; target "done" requests that a running turn settle (falls back to interrupting it). A card already in the requested column reports a no-op (alreadyInProgress / alreadyDone). Awaiting-you is a human-attention state: target "inProgress" reports a no-op with awaitingYou=true for pending approval/input or a stuck live turn (a failed card instead restarts through the settled-thread path), and target "done" is prohibited.',
      inputSchema: {
        type: "object",
        properties: {
          threadId: {
            type: "string",
            description: "Thread id of the card to move.",
          },
          target: { type: "string", enum: ["inProgress", "done"] },
          message: {
            type: "string",
            maxLength: MAX_KANBAN_TEXT_CHARS,
            description:
              "Prompt/message for the started turn. Required when restarting a settled thread (a card outside In Progress with a completed turn).",
          },
        },
        required: ["threadId", "target"],
        additionalProperties: false,
      },
      annotations: {
        title: "Move a Kanban card",
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    handler: withKanbanToolAudit(
      "synara_move_kanban_card",
      withKanbanWriteConcurrencyGuard(
        (args, context) =>
          Effect.suspend(() =>
            Effect.gen(function* () {
              yield* requireKanbanWriteAuthority(context);
              const threadId = readStringArg(args, "threadId", {
                required: true,
              })!;
              const target = readStringArg(args, "target", { required: true })!;
              if (target !== "inProgress" && target !== "done") {
                return yield* Effect.fail(
                  new ToolInputError(`Argument "target" must be "inProgress" or "done".`),
                );
              }
              const message = readStringArg(args, "message") ?? null;
              if (message !== null) {
                yield* checkTextLength("message", message, MAX_KANBAN_TEXT_CHARS);
              }
              const caller = yield* requireThreadShell(context.callerThreadId).pipe(
                Effect.mapError((error) => new ToolInputError(errorText(error))),
              );
              const card = yield* requireDrivableKanbanCard(caller, threadId);
              const at = now();
              const cardView = deriveCard(card, at, context.callerThreadId);
              const currentColumn = cardView.column;
              const cardPayload = (column: string) => ({
                threadId,
                column,
                attention: cardView.attention,
              });
              if (target === "inProgress") {
                if (currentColumn === "awaitingYou" && !cardView.attention.includes("failed")) {
                  return mcpToolResultJson({
                    threadId,
                    target,
                    alreadyInProgress: true,
                    awaitingYou: true,
                    card: cardPayload(currentColumn),
                  });
                }
                if (currentColumn === "inProgress") {
                  return mcpToolResultJson({
                    threadId,
                    target,
                    alreadyInProgress: true,
                    card: cardPayload(currentColumn),
                  });
                }
                const requiredMessage = message ?? (card.latestTurn ? null : "Continue this task.");
                if (!requiredMessage) {
                  return yield* Effect.fail(
                    new ToolInputError(
                      'Argument "message" is required to restart a settled thread into a new turn.',
                    ),
                  );
                }
                yield* startTurn({
                  threadId,
                  message: requiredMessage,
                  dispatchMode: "queue",
                  runtimeMode: card.runtimeMode,
                  interactionMode: card.interactionMode,
                }).pipe(Effect.mapError((error) => new ToolInputError(errorText(error))));
                return mcpToolResultJson({
                  threadId,
                  target,
                  turnStarted: true,
                  card: cardPayload("inProgress"),
                });
              }
              if (currentColumn === "awaitingYou") {
                return yield* Effect.fail(
                  new ToolInputError(
                    "Awaiting-you cards cannot be force-moved: wait for the human response, then poll with synara_read_kanban_card.",
                  ),
                );
              }
              if (currentColumn === "done") {
                return mcpToolResultJson({
                  threadId,
                  target,
                  alreadyDone: true,
                  card: cardPayload(currentColumn),
                });
              }
              if (!threadHasInFlightTurn(card)) {
                return yield* Effect.fail(
                  new GatewayToolError(
                    "operation_failed",
                    `Card "${threadId}" has no in-flight turn to settle; only a running card can be moved to Done.`,
                    { threadId, target, column: currentColumn },
                  ),
                );
              }
              const dispatched = yield* interruptTurn({ threadId }).pipe(
                Effect.mapError((error) => new ToolInputError(errorText(error))),
              );
              return mcpToolResultJson({
                threadId,
                target,
                interruptRequested: true,
                eventSequence: dispatched.sequence,
                card: cardPayload(currentColumn),
              });
            }).pipe(Effect.catch(catchToolError)),
          ),
        threadInFlightKey,
      ),
    ),
  };

  const createDraft: ToolEntry = {
    requiredCapability: "thread:write",
    requiresActiveTurn: true,
    definition: {
      name: "synara_create_kanban_draft",
      description:
        "Create a Kanban draft card from a local-checkout thread: starts a new Synara thread without starting a turn, so the card renders in Draft until synara_move_kanban_card starts its work with a message. Optional description is stored as the thread notes. requestId is required as the in-flight concurrency key but drafts are not idempotent: every call creates one thread, so never retry blindly — check the board first.",
      inputSchema: {
        type: "object",
        properties: {
          title: {
            type: "string",
            maxLength: MAX_KANBAN_TITLE_CHARS,
            description: "Task title.",
          },
          description: {
            type: "string",
            maxLength: MAX_KANBAN_NOTES_CHARS,
            description: "Optional task description; stored as the thread notes.",
          },
          projectId: {
            type: "string",
            description: "Project to attach the draft to.",
          },
          model: {
            type: "string",
            description: "Model slug override (defaults to caller).",
          },
          requestId: {
            type: "string",
            maxLength: 256,
            description: "Concurrency key for this draft request.",
          },
        },
        required: ["title", "requestId"],
        additionalProperties: false,
      },
      annotations: {
        title: "Create a Kanban draft",
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    handler: withKanbanToolAudit(
      "synara_create_kanban_draft",
      withKanbanWriteConcurrencyGuard(
        (args, context) =>
          Effect.suspend(() =>
            Effect.gen(function* () {
              yield* requireKanbanWriteAuthority(context);
              if (!createDraftThread || !updateThreadMeta) {
                return yield* Effect.fail(
                  new ToolInputError(
                    "synara_create_kanban_draft is unavailable: the gateway wiring provides no draft creation.",
                  ),
                );
              }
              const title = readStringArg(args, "title", { required: true })!;
              const description = readStringArg(args, "description");
              yield* checkTextLength("title", title, MAX_KANBAN_TITLE_CHARS);
              if (description !== undefined) {
                yield* checkTextLength("description", description, MAX_KANBAN_NOTES_CHARS);
              }
              const projectId = readStringArg(args, "projectId");
              const model = readStringArg(args, "model");
              readStringArg(args, "requestId", { required: true })!;
              const callerShell = yield* requireThreadShell(context.callerThreadId).pipe(
                Effect.mapError((error) => new ToolInputError(errorText(error))),
              );
              if (callerShell.envMode === "worktree") {
                return yield* Effect.fail(
                  new ToolInputError(
                    "Kanban drafts currently use the local checkout and cannot be created from an isolated worktree. Use synara_create_kanban_task to create an isolated task, or ask the user to create a draft from a local thread.",
                  ),
                );
              }
              if (projectId !== undefined && projectId !== String(callerShell.projectId)) {
                return yield* Effect.fail(
                  new ToolInputError(
                    `Cannot create a draft in project "${projectId}"; use the caller's own project "${callerShell.projectId}".`,
                  ),
                );
              }
              yield* requireOrdinaryKanbanProject(
                callerShell.projectId,
                `Cannot create a Kanban draft from project "${callerShell.projectId}" — container projects have no board.`,
              );
              const { threadId: createdThreadId } = yield* createDraftThread({
                title,
                projectId: String(callerShell.projectId),
                modelSelection: buildModelSelection(
                  context.callerProvider,
                  model,
                  callerShell.modelSelection,
                ),
                runtimeMode:
                  callerShell.runtimeMode === "full-access" ? "full-access" : "approval-required",
                interactionMode: callerShell.interactionMode,
                sourceThreadId: context.callerThreadId,
                sourceTurnId: context.callerTurnId,
              }).pipe(Effect.mapError((error) => new ToolInputError(errorText(error))));
              if (description !== undefined) {
                yield* updateThreadMeta({ threadId: createdThreadId, notes: description }).pipe(
                  Effect.mapError(
                    (error) =>
                      new ToolInputError(
                        `Draft "${createdThreadId}" was created but storing its description failed: ${errorText(error)}`,
                      ),
                  ),
                );
              }
              const threadShell = yield* requireThreadShell(createdThreadId).pipe(Effect.option);
              let createdCard: {
                threadId: string;
                title: string;
                column: KanbanColumnV2Key;
                attention: KanbanAttentionFlag[];
              };
              if (Option.isSome(threadShell)) {
                const thread = threadShell.value;
                const cardView = deriveCard(thread, now(), context.callerThreadId);
                createdCard = {
                  threadId: thread.id,
                  title: thread.title,
                  column: cardView.column,
                  attention: cardView.attention,
                };
              } else {
                createdCard = {
                  threadId: createdThreadId,
                  title,
                  column: "draft" as const,
                  attention: [],
                };
              }
              return mcpToolResultJson({
                threadId: createdThreadId,
                title: createdCard.title,
                status: "draft_created",
                card: {
                  threadId: createdCard.threadId,
                  title: createdCard.title,
                  column: createdCard.column,
                  attention: createdCard.attention,
                },
              });
            }).pipe(Effect.catch(catchToolError)),
          ),
        requestInFlightKey,
      ),
    ),
  };

  const deleteCard: ToolEntry = {
    requiredCapability: "thread:write",
    requiresActiveTurn: true,
    definition: {
      name: "synara_delete_kanban_card",
      description:
        "Delete a Kanban card: permanently deletes the thread behind the card in your own project. Works from any column; archived threads and other projects are rejected. This cannot be undone.",
      inputSchema: {
        type: "object",
        properties: {
          threadId: {
            type: "string",
            description: "Thread id of the card to delete.",
          },
        },
        required: ["threadId"],
        additionalProperties: false,
      },
      annotations: {
        title: "Delete a Kanban card",
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    handler: withKanbanToolAudit(
      "synara_delete_kanban_card",
      withKanbanWriteConcurrencyGuard(
        (args, context) =>
          Effect.suspend(() =>
            Effect.gen(function* () {
              yield* requireKanbanWriteAuthority(context);
              if (!deleteThread) {
                return yield* Effect.fail(
                  new ToolInputError(
                    "synara_delete_kanban_card is unavailable: the gateway wiring provides no deletion.",
                  ),
                );
              }
              const threadId = readStringArg(args, "threadId", { required: true })!;
              const caller = yield* requireThreadShell(context.callerThreadId).pipe(
                Effect.mapError((error) => new ToolInputError(errorText(error))),
              );
              const card = yield* requireDrivableKanbanCard(caller, threadId);
              if (threadHasInFlightTurn(card)) {
                return yield* Effect.fail(
                  new ToolInputError(
                    `Card "${threadId}" has a live turn; settle it with synara_move_kanban_card first — deleting now would strand running provider work.`,
                  ),
                );
              }
              yield* deleteThread({ threadId }).pipe(
                Effect.mapError((error) => new ToolInputError(errorText(error))),
              );
              return mcpToolResultJson({ threadId, deleted: true });
            }).pipe(Effect.catch(catchToolError)),
          ),
        threadInFlightKey,
      ),
    ),
  };

  const updateCard: ToolEntry = {
    requiredCapability: "thread:write",
    requiresActiveTurn: true,
    definition: {
      name: "synara_update_kanban_card",
      description:
        "Edit a Kanban card's title and/or description (stored as the thread notes) in your own project. Provide at least one of title/description. Works from any column; archived threads and other projects are rejected. Starts and settles no work — use synara_move_kanban_card for that.",
      inputSchema: {
        type: "object",
        properties: {
          threadId: {
            type: "string",
            description: "Thread id of the card to edit.",
          },
          title: {
            type: "string",
            maxLength: MAX_KANBAN_TITLE_CHARS,
            description: "New title.",
          },
          description: {
            type: "string",
            maxLength: MAX_KANBAN_NOTES_CHARS,
            description: "New description; stored as the thread notes.",
          },
        },
        required: ["threadId"],
        additionalProperties: false,
      },
      annotations: {
        title: "Update a Kanban card",
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    handler: withKanbanToolAudit(
      "synara_update_kanban_card",
      withKanbanWriteConcurrencyGuard(
        (args, context) =>
          Effect.suspend(() =>
            Effect.gen(function* () {
              yield* requireKanbanWriteAuthority(context);
              if (!updateThreadMeta) {
                return yield* Effect.fail(
                  new ToolInputError(
                    "synara_update_kanban_card is unavailable: the gateway wiring provides no metadata update.",
                  ),
                );
              }
              const threadId = readStringArg(args, "threadId", { required: true })!;
              const title = readStringArg(args, "title");
              const description = readStringArg(args, "description");
              if (title !== undefined) {
                yield* checkTextLength("title", title, MAX_KANBAN_TITLE_CHARS);
              }
              if (description !== undefined) {
                yield* checkTextLength("description", description, MAX_KANBAN_NOTES_CHARS);
              }
              if (title === undefined && description === undefined) {
                return yield* Effect.fail(
                  new ToolInputError('Provide "title" and/or "description" to update.'),
                );
              }
              const caller = yield* requireThreadShell(context.callerThreadId).pipe(
                Effect.mapError((error) => new ToolInputError(errorText(error))),
              );
              const card = yield* requireDrivableKanbanCard(caller, threadId);
              yield* updateThreadMeta({
                threadId,
                ...(title !== undefined ? { title } : {}),
                ...(description !== undefined ? { notes: description } : {}),
              }).pipe(Effect.mapError((error) => new ToolInputError(errorText(error))));
              const cardView = deriveCard(card, now(), context.callerThreadId);
              return mcpToolResultJson({
                threadId,
                title: title ?? card.title,
                titleUpdated: title !== undefined,
                descriptionUpdated: description !== undefined,
                card: {
                  threadId,
                  title: title ?? card.title,
                  column: cardView.column,
                },
              });
            }).pipe(Effect.catch(catchToolError)),
          ),
        threadInFlightKey,
      ),
    ),
  };

  const setGoal: ToolEntry = {
    requiredCapability: "thread:write",
    requiresActiveTurn: true,
    definition: {
      name: "synara_set_kanban_goal",
      description:
        "Set the persistent goal on a card's thread in your own project, from any column including live cards. Pass null or an empty string to clear the goal. Archived threads and other projects are rejected.",
      inputSchema: {
        type: "object",
        properties: {
          threadId: {
            type: "string",
            description: "Thread id of the card whose goal to set.",
          },
          goal: {
            type: ["string", "null"],
            maxLength: THREAD_GOAL_MAX_CHARS,
            description: "Persistent objective. Pass null or an empty string to clear it.",
          },
        },
        required: ["threadId", "goal"],
        additionalProperties: false,
      },
      annotations: {
        title: "Set a Kanban card goal",
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    handler: withKanbanToolAudit(
      "synara_set_kanban_goal",
      withKanbanWriteConcurrencyGuard(
        (args, context) =>
          Effect.suspend(() =>
            Effect.gen(function* () {
              yield* requireKanbanWriteAuthority(context);
              if (!updateThreadMeta) {
                return yield* Effect.fail(
                  new ToolInputError(
                    "synara_set_kanban_goal is unavailable: the gateway wiring provides no metadata update.",
                  ),
                );
              }
              const threadId = readStringArg(args, "threadId", { required: true })!;
              if (!("goal" in args)) {
                return yield* Effect.fail(new ToolInputError('Missing required argument "goal".'));
              }
              const rawGoal = args.goal;
              if (rawGoal !== null && typeof rawGoal !== "string") {
                return yield* Effect.fail(
                  new ToolInputError('Argument "goal" must be a string or null.'),
                );
              }
              const goal = rawGoal === null ? "" : rawGoal.trim();
              if (goal.length > THREAD_GOAL_MAX_CHARS) {
                return yield* Effect.fail(
                  new ToolInputError(
                    `Argument "goal" must be at most ${THREAD_GOAL_MAX_CHARS} characters.`,
                  ),
                );
              }
              const caller = yield* requireThreadShell(context.callerThreadId).pipe(
                Effect.mapError((error) => new ToolInputError(errorText(error))),
              );
              yield* requireDrivableKanbanCard(caller, threadId);
              yield* updateThreadMeta({ threadId, goal }).pipe(
                Effect.mapError((error) => new ToolInputError(errorText(error))),
              );
              return mcpToolResultJson({ threadId, goal: goal || null });
            }).pipe(Effect.catch(catchToolError)),
          ),
        threadInFlightKey,
      ),
    ),
  };

  return [readBoard, readCard, createTask, moveCard, createDraft, deleteCard, updateCard, setGoal];
}
