// FILE: mateMemory.ts (MateService helper)
// Purpose: The I/O half of mate memory, kept out of MateService.ts: reads the Hub work records of
//          every mate into the shared project notes a mate's turn carries (projectNotes.ts), and
//          runs the background memory capture of a mate's chat (memoryCapture.ts): one review
//          through the text model the user picked in Settings, saved with the same remember path
//          `synara_project_remember` uses, and a cursor so each message is reviewed once.
// Layer: Server service helper (built inside MateServiceLive)
// Exports: makeMateMemory, MateMemoryDeps

import { createHash } from "node:crypto";

import type {
  HubWorkRecord,
  Mate,
  OrchestrationMessage,
  OrchestrationProjectShell,
  OrchestrationThreadShell,
  ProjectAgentConfig,
  ProjectId,
  ServerSettings,
  ThreadId,
} from "@synara/contracts";
import { Duration, Effect, Option } from "effect";

import { isHumanMessage } from "../../agentGateway/hubWorkSource.ts";
import type { TextGenerationShape } from "../../git/Services/TextGeneration.ts";
import { resolveSettingsTextGenerationInput } from "../../git/textGenerationSelection.ts";
import type { MateRepositoryShape } from "../../persistence/Services/MateRepository.ts";
import type { ProjectAgentServiceShape } from "../../projectAgent/Services/ProjectAgentService.ts";
import {
  MEMORY_CAPTURE_RETRY_MS,
  acceptCapturedNotes,
  canReviewForMemory,
  captureNoteBody,
  pendingCaptureMessages,
  planMemoryCapture,
} from "../memoryCapture.ts";
import { PROJECT_NOTES_WINDOW_MS, buildProjectNotes, type ProjectNotes } from "../projectNotes.ts";

/** A review that takes longer than this is dropped and retried later. */
const CAPTURE_GENERATION_TIMEOUT_MS = 90_000;

const IN_FLIGHT = new Set<HubWorkRecord["state"]>(["queued", "starting", "working", "waiting"]);

export interface MateMemoryDeps {
  readonly repository: Pick<
    MateRepositoryShape,
    "getMemoryCaptureCursor" | "putMemoryCaptureCursor"
  >;
  readonly projectAgent: Pick<ProjectAgentServiceShape, "remember">;
  readonly textGeneration: Option.Option<Pick<TextGenerationShape, "extractMemoryNotes">>;
  readonly getServerSettings: Effect.Effect<ServerSettings, unknown>;
  readonly listItems: (projectId: ProjectId) => Effect.Effect<readonly HubWorkRecord[]>;
  readonly threadShellsByIds: (
    threadIds: readonly ThreadId[],
  ) => Effect.Effect<readonly OrchestrationThreadShell[]>;
  readonly threadShell: (threadId: ThreadId) => Effect.Effect<OrchestrationThreadShell | null>;
  readonly projectShellsByIds: (
    projectIds: readonly ProjectId[],
  ) => Effect.Effect<readonly OrchestrationProjectShell[]>;
  readonly threadMessages: (threadId: ThreadId) => Effect.Effect<readonly OrchestrationMessage[]>;
  readonly deniedTurns: (threadId: ThreadId) => Effect.Effect<ReadonlySet<string>, unknown>;
  readonly readMemoryIndex: (projectId: ProjectId) => Effect.Effect<string>;
  readonly configOption: (projectId: ProjectId) => Effect.Effect<Option.Option<ProjectAgentConfig>>;
}

const time = (iso: string | null | undefined) => (iso ? Date.parse(iso) || 0 : 0);

export function makeMateMemory(deps: MateMemoryDeps) {
  /**
   * The shared project notes for `mate`: Hub work of every mate in the repository projects its
   * scope covers. A mate's own Hub is not a repository and never gets notes.
   */
  const projectNotesFor = (mate: Mate, mates: readonly Mate[], nowMs: number) =>
    Effect.gen(function* () {
      const hubIds = new Set<string>(mates.map((entry) => entry.id));
      const covers = (projectId: string) =>
        !hubIds.has(projectId) &&
        (mate.scope.projects === "all" ||
          mate.scope.projects.some((covered) => covered === projectId));
      const perMate = yield* Effect.forEach(
        mates,
        (entry) =>
          deps
            .listItems(entry.id)
            .pipe(Effect.map((items) => items.map((item) => ({ entry, item })))),
        { concurrency: 4 },
      );
      const records = perMate
        .flat()
        .filter(
          ({ item }) =>
            covers(item.targetProjectId) &&
            (IN_FLIGHT.has(item.state) || nowMs - time(item.updatedAt) <= PROJECT_NOTES_WINDOW_MS),
        );
      if (records.length === 0) return [] as ProjectNotes[];
      const workerIds = records.flatMap(({ item }) =>
        item.workerThreadId ? [item.workerThreadId] : [],
      );
      const shells = new Map(
        (workerIds.length > 0 ? yield* deps.threadShellsByIds(workerIds) : []).map(
          (shell) => [shell.id as string, shell] as const,
        ),
      );
      const projectIds = [...new Set(records.map(({ item }) => item.targetProjectId))];
      const projectNames = new Map(
        (yield* deps.projectShellsByIds(projectIds)).map(
          (project) => [project.id as string, project.title] as const,
        ),
      );
      return buildProjectNotes({
        tasks: records.map(({ entry, item }) => {
          const shell = item.workerThreadId ? (shells.get(item.workerThreadId) ?? null) : null;
          const pr = shell?.lastKnownPr ?? null;
          return {
            projectId: item.targetProjectId,
            mateName: entry.id === mate.id ? `${entry.name} (you)` : entry.name,
            title: item.title,
            state: item.state,
            updatedAt: item.updatedAt,
            threadId: shell?.id ?? null,
            attention: shell?.hasPendingApprovals
              ? "approval"
              : shell?.hasPendingUserInput
                ? "question"
                : shell?.usageLimitRecovery
                  ? shell.usageLimitRecovery.state === "resuming"
                    ? "resuming"
                    : "limit"
                  : shell?.latestTurn?.state === "interrupted"
                    ? "interrupted"
                    : shell?.latestTurn?.state === "error"
                      ? "error"
                      : undefined,
            branch: shell?.branch ?? null,
            pr: pr ? { number: pr.number, state: pr.state, isDraft: pr.isDraft } : null,
            resultSummary: item.resultSummary,
          };
        }),
        projectNames,
        covers,
        nowMs,
      });
    }).pipe(Effect.orElseSucceed(() => [] as ProjectNotes[]));

  /** Mates whose review is running, and when a failed one may try again. */
  const capturing = new Set<string>();
  const retryAfter = new Map<string, number>();

  /**
   * One memory review of `mate`'s chat when it is due: the user's new messages go to the text
   * model with the memory index, and each note that quotes the user is saved. Returns the number
   * of notes saved. Never runs twice at once for one mate.
   */
  const captureFor = (mate: Pick<Mate, "id" | "threadId" | "status">, nowMs: number) =>
    Effect.suspend(() => {
      if (capturing.has(mate.id) || nowMs < (retryAfter.get(mate.id) ?? 0)) {
        return Effect.succeed(0);
      }
      capturing.add(mate.id);
      return Effect.gen(function* () {
        if (Option.isNone(deps.textGeneration) || mate.status === "paused") return 0;
        const config = yield* deps.configOption(mate.id);
        // The Hub's capture switch and its memory switch (every mate is created with both on).
        if (
          Option.isNone(config) ||
          !config.value.captureEnabled ||
          config.value.autoMemoryEnabled !== true
        ) {
          return 0;
        }
        const messages = yield* deps.threadMessages(mate.threadId);
        const cursor = yield* deps.repository.getMemoryCaptureCursor(mate.id);
        const pending = pendingCaptureMessages({
          messages: messages.filter(isHumanMessage).map((message) => ({
            id: message.id,
            text: message.text,
            createdAt: message.createdAt,
          })),
          cursor: cursor
            ? { messageId: cursor.messageId, createdAt: cursor.messageCreatedAt }
            : null,
          nowMs,
        });
        if (pending.length === 0) return 0;
        const shell = yield* deps.threadShell(mate.threadId);
        const plan = planMemoryCapture({
          pending,
          lastActivityMs: Math.max(
            ...messages.map((message) => time(message.updatedAt ?? message.createdAt)),
            time(shell?.latestTurn?.completedAt),
            time(shell?.latestTurn?.requestedAt),
          ),
          turnRunning:
            (shell?.session?.activeTurnId ?? null) !== null ||
            shell?.latestTurn?.state === "running",
          nowMs,
        });
        if (plan.kind === "wait") return 0;
        const routing = resolveSettingsTextGenerationInput(yield* deps.getServerSettings);
        if (!routing) return 0;
        // A provider can end its turn directly after the user declines a memory write.
        // Never let the later background pass silently perform that rejected action.
        const denied = yield* deps.deniedTurns(mate.threadId);
        const excluded = new Set(
          messages.filter((m) => m.turnId && denied.has(m.turnId)).map((m) => String(m.id)),
        );
        // A busy batch must not pass a message whose tool approval is still undecided.
        const active =
          shell?.session?.activeTurnId ??
          (shell?.latestTurn?.state === "running" ? shell.latestTurn.turnId : null);
        if (
          active &&
          messages.some((m) => m.turnId === active && plan.batch.some((entry) => entry.id === m.id))
        )
          return 0;
        const review = plan.batch.filter(
          (message) => !excluded.has(message.id) && canReviewForMemory(message.text),
        );
        const advance = deps.repository.putMemoryCaptureCursor({
          projectId: mate.id,
          messageId: plan.cursor.messageId,
          messageCreatedAt: plan.cursor.createdAt,
          reviewedAt: new Date(nowMs).toISOString(),
        });
        if (review.length === 0) {
          yield* advance;
          return 0;
        }
        const memoryIndex = yield* deps.readMemoryIndex(mate.id);
        const [project] = yield* deps.projectShellsByIds([mate.id]);
        const generated = yield* deps.textGeneration.value
          .extractMemoryNotes({
            cwd: project?.workspaceRoot ?? process.cwd(),
            messages: review.map((message) => message.text),
            memoryIndex,
            ...(routing.codexHomePath ? { codexHomePath: routing.codexHomePath } : {}),
            modelSelection: routing.modelSelection,
            ...(routing.providerOptions ? { providerOptions: routing.providerOptions } : {}),
          })
          .pipe(Effect.timeoutOption(Duration.millis(CAPTURE_GENERATION_TIMEOUT_MS)));
        if (Option.isNone(generated)) {
          return yield* Effect.fail(new Error("The memory review timed out."));
        }
        const notes = acceptCapturedNotes({
          candidates: Array.isArray(generated.value.notes) ? generated.value.notes : [],
          messages: review,
          memoryIndex,
        });
        for (const note of notes) {
          const body = captureNoteBody(note.note, note.quote);
          // Keyed by the note, so a review replayed after a crash saves nothing twice.
          const digest = createHash("sha256").update(body).digest("hex").slice(0, 24);
          yield* deps.projectAgent.remember(
            {
              requestId: `mates-capture:${mate.id}:${digest}`,
              projectId: mate.id,
              note: body,
              title: note.title,
            },
            { kind: "coordinator", threadId: mate.threadId, projectId: mate.id },
          );
        }
        yield* advance;
        retryAfter.delete(mate.id);
        if (notes.length > 0) {
          yield* Effect.logInfo("mates.memory_capture.saved", {
            mateId: mate.id,
            notes: notes.length,
          });
        }
        return notes.length;
      }).pipe(
        Effect.catch((error) => {
          retryAfter.set(mate.id, nowMs + MEMORY_CAPTURE_RETRY_MS);
          return Effect.logWarning("mates.memory_capture.failed", {
            mateId: mate.id,
            error: String(error),
          }).pipe(Effect.as(0));
        }),
        Effect.ensuring(Effect.sync(() => capturing.delete(mate.id))),
      );
    });

  return { projectNotesFor, captureFor };
}
