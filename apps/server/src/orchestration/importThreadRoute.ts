// FILE: importThreadRoute.ts
// Purpose: Imports provider-native sessions and binds them to Synara thread projections.
//          Serves Cursor, Droid, OpenCode and Oh My Pi; Codex and Claude Code go
//          through project import (projectImportRoute.ts).
// Layer: Orchestration command handler
// Exports: makeImportThreadHandler.

import {
  CommandId,
  OMP_THINKING_LEVEL_OPTIONS,
  type ModelSelection,
  type ModelSlug,
  type OmpThinkingLevel,
  type OrchestrationImportThreadInput,
  type ProviderInstanceId,
  type ProviderKind,
  type ProviderStartOptions,
  type ServerSettings,
  type ThreadHandoffImportedMessage,
  type ThreadId,
} from "@synara/contracts";
import {
  providerStartOptionsFromInstance,
  resolveModelSelectionInstanceId,
  resolveProviderInstance,
  type ResolvedProviderInstance,
} from "@synara/shared/providerInstances";
import {
  deriveAssociatedWorktreeMetadata,
  workspaceRootsEqual,
} from "@synara/shared/threadWorkspace";
import type { FileSystem, Path } from "effect";
import { Data, Effect, Option } from "effect";

import { resolveThreadWorkspaceCwd } from "../checkpointing/Utils";
import { ensureProviderEnabled } from "../provider/enabledProviderAdapter";
import type { OrchestrationEngineShape } from "./Services/OrchestrationEngine";
import type { ProjectionSnapshotQueryShape } from "./Services/ProjectionSnapshotQuery";
import type { ProviderThreadSnapshot } from "../provider/Services/ProviderAdapter";
import type { ProviderAdapterRegistryShape } from "../provider/Services/ProviderAdapterRegistry";
import type { ProviderServiceShape } from "../provider/Services/ProviderService";
import type { ServerSettingsShape } from "../serverSettings";
import { parseManagedWorktreeWorkspaceRoot } from "../workspace/managedWorktree";
import {
  mapFactorySnapshotMessages,
  mapOmpSnapshotMessages,
  mapOpenCodeSnapshotMessages,
} from "./importedThreadMessages";

type ImportThreadRequest = OrchestrationImportThreadInput;

class ImportThreadError extends Data.TaggedError("ImportThreadError")<{
  readonly message: string;
}> {}

function importMessagesError(message: string): ImportThreadError {
  return new ImportThreadError({ message });
}

function providerResumeCursorForImport(provider: ProviderKind, externalId: string): unknown {
  switch (provider) {
    case "droid":
    case "omp":
      return { schemaVersion: 1, sessionId: externalId };
    case "opencode":
      return { openCodeSessionId: externalId };
    default:
      return { threadId: externalId };
  }
}

function mapProviderSessionStatusToOrchestrationStatus(
  status: "connecting" | "ready" | "running" | "error" | "closed",
): "starting" | "ready" | "running" | "error" | "stopped" {
  switch (status) {
    case "connecting":
      return "starting";
    case "running":
      return "running";
    case "error":
      return "error";
    case "closed":
      return "stopped";
    case "ready":
    default:
      return "ready";
  }
}

export function resolveImportedThreadProviderOptionsForSettings(
  settings: ServerSettings,
  modelSelection: ModelSelection,
): {
  readonly instance: ResolvedProviderInstance;
  readonly providerOptions: ProviderStartOptions | undefined;
} {
  const instanceId = resolveModelSelectionInstanceId(modelSelection);
  const instance = resolveProviderInstance(settings, { instanceId });
  if (!instance) {
    throw importMessagesError(`Unknown provider instance '${instanceId}' for thread import.`);
  }
  if (!instance.enabled) {
    throw importMessagesError(`Provider instance '${instanceId}' is disabled for thread import.`);
  }
  return { instance, providerOptions: providerStartOptionsFromInstance(instance) };
}

export interface ImportThreadHandlerOptions {
  readonly fileSystem: FileSystem.FileSystem;
  readonly orchestrationEngine: OrchestrationEngineShape;
  readonly path: Path.Path;
  readonly platform: NodeJS.Platform;
  readonly projectionSnapshotQuery: ProjectionSnapshotQueryShape;
  readonly providerAdapterRegistry: ProviderAdapterRegistryShape;
  readonly providerService: ProviderServiceShape;
  readonly serverSettings: ServerSettingsShape;
}

export function makeImportThreadHandler(options: ImportThreadHandlerOptions) {
  const dispatchImportedMessages = (input: {
    readonly createdAt: string;
    readonly messages: ReadonlyArray<ThreadHandoffImportedMessage>;
    readonly threadId: ThreadId;
  }) =>
    input.messages.length === 0
      ? Effect.void
      : options.orchestrationEngine.dispatch({
          type: "thread.messages.import",
          commandId: CommandId.makeUnsafe(crypto.randomUUID()),
          threadId: input.threadId,
          messages: input.messages,
          createdAt: input.createdAt,
        });

  const resolveImportedProviderThreadContext = Effect.fn(function* (input: {
    readonly provider: "droid" | "opencode" | "omp";
    readonly externalId: string;
    readonly providerInstanceId: ProviderInstanceId;
    readonly projectWorkspaceRoot: string;
    readonly fallbackCwd?: string;
    readonly prefetchedSnapshot?: ProviderThreadSnapshot | null;
    readonly providerOptions?: ProviderStartOptions;
  }) {
    const adapter = yield* options.providerAdapterRegistry.getByProvider(input.provider);
    const readExternalThread = adapter.readExternalThread;
    if (!readExternalThread && input.prefetchedSnapshot === undefined) return null;

    const snapshot =
      input.prefetchedSnapshot !== undefined
        ? input.prefetchedSnapshot
        : yield* readExternalThread!({
            externalThreadId: input.externalId,
            providerInstanceId: input.providerInstanceId,
            ...(input.fallbackCwd ? { cwd: input.fallbackCwd } : {}),
            ...(input.providerOptions ? { providerOptions: input.providerOptions } : {}),
          }).pipe(Effect.catch(() => Effect.succeed(null)));
    const externalCwd = snapshot?.cwd?.trim();
    if (!externalCwd) return null;

    if (
      workspaceRootsEqual(input.projectWorkspaceRoot, externalCwd, {
        platform: options.platform,
      })
    ) {
      return {
        runtimeCwd: externalCwd,
        patch: {
          envMode: "local" as const,
          worktreePath: null,
          associatedWorktreePath: null,
          associatedWorktreeBranch: null,
          associatedWorktreeRef: null,
        },
      };
    }

    const relativeToProjectRoot = options.path.relative(input.projectWorkspaceRoot, externalCwd);
    if (
      relativeToProjectRoot.length > 0 &&
      !relativeToProjectRoot.startsWith("..") &&
      !options.path.isAbsolute(relativeToProjectRoot)
    ) {
      return {
        runtimeCwd: externalCwd,
        patch: null,
      };
    }

    let currentPath = externalCwd;
    while (true) {
      const gitPointerFileContents = yield* options.fileSystem
        .readFileString(options.path.join(currentPath, ".git"))
        .pipe(Effect.catch(() => Effect.succeed(null)));

      if (gitPointerFileContents) {
        const workspaceRoot = parseManagedWorktreeWorkspaceRoot({
          gitPointerFileContents,
          path: options.path,
          worktreePath: currentPath,
        });
        if (
          workspaceRoot &&
          workspaceRootsEqual(input.projectWorkspaceRoot, workspaceRoot, {
            platform: options.platform,
          })
        ) {
          return {
            runtimeCwd: externalCwd,
            patch: {
              envMode: "worktree" as const,
              branch: null,
              worktreePath: currentPath,
              ...deriveAssociatedWorktreeMetadata({
                branch: null,
                worktreePath: currentPath,
              }),
            },
          };
        }
      }

      const parentPath = options.path.dirname(currentPath);
      if (parentPath === currentPath) return null;
      currentPath = parentPath;
    }
  });

  const importOpenCodeCompatibleThreadHistory = Effect.fn(function* (input: {
    readonly importedAt: string;
    readonly provider: "opencode";
    readonly threadId: ThreadId;
  }) {
    const adapter = yield* options.providerAdapterRegistry.getByProvider(input.provider);
    const snapshot = yield* adapter
      .readThread(input.threadId)
      .pipe(
        Effect.mapError((cause) =>
          importMessagesError(
            cause instanceof Error && cause.message.length > 0
              ? cause.message
              : "Failed to read OpenCode session history.",
          ),
        ),
      );

    yield* dispatchImportedMessages({
      threadId: input.threadId,
      messages: mapOpenCodeSnapshotMessages({
        threadId: input.threadId,
        turns: snapshot.turns,
        importedAt: input.importedAt,
      }),
      createdAt: input.importedAt,
    });
  });

  const importDroidThreadHistory = Effect.fn(function* (input: {
    readonly externalId: string;
    readonly importedAt: string;
    readonly threadId: ThreadId;
  }) {
    const adapter = yield* options.providerAdapterRegistry.getByProvider("droid");
    if (!adapter.readExternalThread) {
      return yield* Effect.fail(importMessagesError("Droid session import is unavailable."));
    }
    const snapshot = yield* adapter
      .readExternalThread({ externalThreadId: input.externalId })
      .pipe(
        Effect.mapError((cause) =>
          importMessagesError(
            cause instanceof Error && cause.message.length > 0
              ? cause.message
              : "Failed to read Droid session history.",
          ),
        ),
      );
    yield* dispatchImportedMessages({
      threadId: input.threadId,
      messages: mapFactorySnapshotMessages({
        threadId: input.threadId,
        turns: snapshot.turns,
        importedAt: input.importedAt,
      }),
      createdAt: input.importedAt,
    });
  });

  const importOmpThreadHistory = Effect.fn(function* (input: {
    readonly snapshot: ProviderThreadSnapshot;
    readonly importedAt: string;
    readonly threadId: ThreadId;
  }) {
    yield* dispatchImportedMessages({
      threadId: input.threadId,
      messages: mapOmpSnapshotMessages({
        threadId: input.threadId,
        turns: input.snapshot.turns,
        importedAt: input.importedAt,
      }),
      createdAt: input.importedAt,
    });
  });

  const resolveThreadProviderOptions = Effect.fn(function* (input: {
    readonly modelSelection: ModelSelection;
  }) {
    const settings = yield* options.serverSettings.getSettings.pipe(
      Effect.mapError((cause) =>
        importMessagesError(
          cause instanceof Error && cause.message.length > 0
            ? cause.message
            : "Failed to load provider instance settings.",
        ),
      ),
    );
    return yield* Effect.try({
      try: () => resolveImportedThreadProviderOptionsForSettings(settings, input.modelSelection),
      catch: (cause) =>
        cause instanceof ImportThreadError
          ? cause
          : importMessagesError("Failed to resolve provider instance for thread import."),
    });
  });

  return Effect.fnUntraced(function* (body: ImportThreadRequest) {
    const threadOption = yield* options.projectionSnapshotQuery.getThreadDetailById(body.threadId);
    if (Option.isNone(threadOption)) {
      return yield* Effect.fail(importMessagesError(`Thread '${body.threadId}' was not found.`));
    }
    const thread = threadOption.value;

    if (thread.session && thread.session.status !== "stopped") {
      return yield* Effect.fail(
        importMessagesError(`Thread '${body.threadId}' already has an active provider session.`),
      );
    }

    yield* ensureProviderEnabled(thread.modelSelection.provider, options.serverSettings);

    const projectOption = yield* options.projectionSnapshotQuery.getProjectShellById(
      thread.projectId,
    );
    const project = Option.getOrNull(projectOption);
    const cwd = resolveThreadWorkspaceCwd({
      thread,
      projects: project
        ? [
            {
              id: project.id,
              kind: project.kind,
              workspaceRoot: project.workspaceRoot,
            },
          ]
        : [],
    });
    const externalId = body.externalId.trim();
    const resolvedProvider = yield* resolveThreadProviderOptions({
      modelSelection: thread.modelSelection,
    });
    const provider = resolvedProvider.instance.driver;
    const providerOptions = resolvedProvider.providerOptions;
    // Codex and Claude Code conversations enter Synara only as independent
    // copies through project import, never by resuming the original here.
    if (provider === "codex" || provider === "claudeAgent") {
      return yield* Effect.fail(
        importMessagesError(
          "Codex and Claude Code conversations are imported through project import.",
        ),
      );
    }

    // OMP sessions are file-backed JSONL transcripts. Read the session file
    // once up front: it supplies the transcript, the stored cwd for env
    // detection, and the last-used model so the imported thread keeps running
    // the model the source session used (omp has no static default model).
    const ompImportSnapshot =
      provider === "omp"
        ? yield* Effect.gen(function* () {
            const adapter = yield* options.providerAdapterRegistry.getByProvider("omp");
            if (!adapter.readExternalThread) {
              return yield* Effect.fail(
                importMessagesError("Oh My Pi session import is unavailable."),
              );
            }
            return yield* adapter
              .readExternalThread({
                externalThreadId: externalId,
                providerInstanceId: resolvedProvider.instance.instanceId,
                ...(cwd ? { cwd } : {}),
                ...(providerOptions ? { providerOptions } : {}),
              })
              .pipe(
                Effect.mapError((cause) =>
                  importMessagesError(
                    cause instanceof Error && cause.message.length > 0
                      ? cause.message
                      : `Oh My Pi session '${externalId}' was not found on this machine.`,
                  ),
                ),
              );
          })
        : null;

    const ompLastUsedModel = ompImportSnapshot?.lastUsedModel;
    const ompThinkingLevel =
      ompLastUsedModel?.thinkingLevel &&
      (OMP_THINKING_LEVEL_OPTIONS as readonly string[]).includes(ompLastUsedModel.thinkingLevel)
        ? (ompLastUsedModel.thinkingLevel as OmpThinkingLevel)
        : undefined;
    const effectiveModelSelection: ModelSelection =
      ompLastUsedModel !== undefined
        ? {
            provider: "omp",
            ...(thread.modelSelection.instanceId
              ? { instanceId: thread.modelSelection.instanceId }
              : {}),
            model: ompLastUsedModel.model as ModelSlug,
            ...(ompThinkingLevel ? { options: { thinkingLevel: ompThinkingLevel } } : {}),
          }
        : thread.modelSelection;

    const importedProviderContext =
      (provider === "droid" || provider === "opencode" || provider === "omp") && project
        ? yield* resolveImportedProviderThreadContext({
            provider,
            externalId,
            providerInstanceId: resolvedProvider.instance.instanceId,
            projectWorkspaceRoot: project.workspaceRoot,
            ...(cwd ? { fallbackCwd: cwd } : {}),
            ...(provider === "omp" ? { prefetchedSnapshot: ompImportSnapshot } : {}),
            ...(providerOptions ? { providerOptions } : {}),
          })
        : null;

    if (importedProviderContext?.patch) {
      yield* options.orchestrationEngine.dispatch({
        type: "thread.meta.update",
        commandId: CommandId.makeUnsafe(crypto.randomUUID()),
        threadId: thread.id,
        ...importedProviderContext.patch,
      });
    }

    if (effectiveModelSelection !== thread.modelSelection) {
      yield* options.orchestrationEngine.dispatch({
        type: "thread.meta.update",
        commandId: CommandId.makeUnsafe(crypto.randomUUID()),
        threadId: thread.id,
        modelSelection: effectiveModelSelection,
      });
    }

    const importResumeCursor = providerResumeCursorForImport(provider, externalId);
    const session = yield* options.providerService.startSession(thread.id, {
      threadId: thread.id,
      provider,
      ...((importedProviderContext?.runtimeCwd ?? cwd)
        ? { cwd: importedProviderContext?.runtimeCwd ?? cwd }
        : {}),
      modelSelection: effectiveModelSelection,
      resumeCursor: importResumeCursor,
      runtimeMode: thread.runtimeMode,
      // Imported provider-native threads were created outside Synara under the
      // native account 0 binding.
      accountOrdinal: 0,
    });

    yield* Effect.gen(function* () {
      if (provider === "droid") {
        yield* importDroidThreadHistory({
          threadId: thread.id,
          externalId,
          importedAt: session.updatedAt,
        });
      } else if (provider === "opencode") {
        yield* importOpenCodeCompatibleThreadHistory({
          provider,
          threadId: thread.id,
          importedAt: session.updatedAt,
        });
      } else if (provider === "omp") {
        if (!ompImportSnapshot) {
          return yield* Effect.fail(importMessagesError("Oh My Pi session import is unavailable."));
        }
        yield* importOmpThreadHistory({
          threadId: thread.id,
          snapshot: ompImportSnapshot,
          importedAt: session.updatedAt,
        });
      }
    }).pipe(
      Effect.onError(() =>
        // Startup precedes history materialization. Roll it back when import
        // cannot finish so no provider child or persisted binding is orphaned.
        options.providerService.stopSession({ threadId: thread.id }).pipe(Effect.ignore),
      ),
    );

    yield* options.orchestrationEngine.dispatch({
      type: "thread.session.set",
      commandId: CommandId.makeUnsafe(crypto.randomUUID()),
      threadId: thread.id,
      session: {
        threadId: thread.id,
        status: mapProviderSessionStatusToOrchestrationStatus(session.status),
        providerName: session.provider,
        providerInstanceId: session.providerInstanceId ?? thread.modelSelection.instanceId,
        runtimeMode: thread.runtimeMode,
        activeTurnId: null,
        lastError: session.lastError ?? null,
        updatedAt: session.updatedAt,
      },
      createdAt: session.updatedAt,
    });

    return { threadId: thread.id };
  });
}
