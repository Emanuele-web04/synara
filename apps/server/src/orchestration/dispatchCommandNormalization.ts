import type {
  ClientOrchestrationCommand,
  OrchestrationCommand,
  ProjectId,
} from "@synara/contracts";
import { isWorkspaceRootWithin, workspaceRootsEqual } from "@synara/shared/threadWorkspace";
import type { FileSystem, Path } from "effect";
import { Effect, Schedule } from "effect";

import { createAttachmentId } from "../attachmentStore";
import { slugifyGroupTitle } from "../groupWorkspaceScaffold";

/** A remote device cannot grant computer access; its Resume resends without the consent that would restore a message's computer access. */
export function withoutRemoteResumeComputerGrant(
  command: ClientOrchestrationCommand,
  principalOwnerId: string,
): ClientOrchestrationCommand {
  if (
    command.type !== "thread.turn.resume" ||
    command.computerControlGeneration === undefined ||
    !principalOwnerId.startsWith("remote-device:")
  ) {
    return command;
  }
  const { computerControlGeneration: _grant, ...withoutGrant } = command;
  return withoutGrant;
}

export interface DispatchCommandNormalizerResult<E> {
  readonly command: OrchestrationCommand;
  /** Run only after the decider accepts the command, so a rejected dispatch never mutates the filesystem. */
  readonly prepareWorkspaceRoot: Effect.Effect<void, E> | null;
}

export interface DispatchCommandNormalizerOptions<E> {
  readonly attachmentsDir: string;
  readonly chatWorkspaceRoot?: string;
  readonly studioWorkspaceRoot?: string;
  readonly groupsWorkspaceRoot?: string;
  readonly fileSystem: FileSystem.FileSystem;
  readonly path: Path.Path;
  readonly canonicalizeProjectWorkspaceRoot: (
    workspaceRoot: string,
    options?: { readonly createIfMissing?: boolean },
  ) => Effect.Effect<string, E>;
  readonly listGroupWorkspaceRoots?: () => Effect.Effect<
    ReadonlyArray<{ readonly projectId: ProjectId; readonly workspaceRoot: string }>,
    E
  >;
  readonly prepareChatWorkspaceRoot?: (workspaceRoot: string) => Effect.Effect<void, E>;
  readonly prepareStudioWorkspaceRoot?: (workspaceRoot: string) => Effect.Effect<void, E>;
  readonly prepareGroupWorkspaceRoot?: (workspaceRoot: string) => Effect.Effect<void, E>;
}

// Scaffolding runs after the decider accepts, so one transient mkdir failure would strand the project without subdirectories; retry briefly.
const WORKSPACE_ROOT_PREPARE_RETRY_SCHEDULE = Schedule.exponential("100 millis").pipe(
  Schedule.take(2),
);

export function makeDispatchCommandNormalizer<E>(options: DispatchCommandNormalizerOptions<E>) {
  // Group folders are derived from the title alone, so same-slug titles (or
  // titles that collapse to the same slug) must not share one folder. Reserve
  // the first free slug against both the live group read-model rows (excluding
  // the command's own project on meta.update) and the directories already on
  // disk under groupsWorkspaceRoot.
  const resolveGroupWorkspaceRoot = (input: {
    readonly kind: string | undefined;
    readonly title: string | undefined;
    readonly workspaceRoot: string;
    readonly excludeProjectId?: ProjectId | undefined;
  }): Effect.Effect<string, E> => {
    const { kind, title, workspaceRoot, excludeProjectId } = input;
    if (kind !== "group" || !options.groupsWorkspaceRoot) {
      return Effect.succeed(workspaceRoot);
    }
    const groupsWorkspaceRoot = options.groupsWorkspaceRoot;
    const baseSlug = slugifyGroupTitle(title?.trim() || workspaceRoot);
    return Effect.gen(function* () {
      const takenRoots: string[] = [];
      let ownRoot: string | null = null;
      if (options.listGroupWorkspaceRoots) {
        const groupRoots = yield* options.listGroupWorkspaceRoots();
        for (const row of groupRoots) {
          if (excludeProjectId !== undefined && row.projectId === excludeProjectId) {
            ownRoot = row.workspaceRoot;
            continue;
          }
          takenRoots.push(row.workspaceRoot);
        }
      }
      const ownDirName = ownRoot === null ? null : options.path.basename(ownRoot).toLowerCase();
      const directoryNames: ReadonlyArray<string> =
        typeof options.fileSystem.readDirectory === "function"
          ? yield* options.fileSystem
              .readDirectory(groupsWorkspaceRoot)
              .pipe(Effect.catch(() => Effect.succeed([] as ReadonlyArray<string>)))
          : [];
      const takenDirNames = new Set(
        directoryNames.map((name) => name.toLowerCase()).filter((name) => name !== ownDirName),
      );
      for (let suffix = 1; ; suffix += 1) {
        const slug = suffix === 1 ? baseSlug : `${baseSlug}-${suffix}`;
        const candidateRoot = options.path.join(groupsWorkspaceRoot, slug);
        const claimedByProject = takenRoots.some((root) =>
          workspaceRootsEqual(root, candidateRoot),
        );
        if (!claimedByProject && !takenDirNames.has(slug.toLowerCase())) {
          return candidateRoot;
        }
      }
    });
  };

  // Chat and group roots live strictly within their parent so equality is excluded; the legacy Studio root equals its parent and must prepare.
  const maybePrepareWorkspaceRoot = (input: {
    readonly kind: "chat" | "studio" | "group";
    readonly command: Extract<
      ClientOrchestrationCommand,
      { type: "project.create" | "project.meta.update" }
    >;
    readonly workspaceRoot: string;
    readonly configuredWorkspaceRoot: string | undefined;
    readonly prepare: ((workspaceRoot: string) => Effect.Effect<void, E>) | undefined;
    readonly prepareWhenEqualToRoot: boolean;
  }) => {
    const {
      kind,
      command,
      workspaceRoot,
      configuredWorkspaceRoot,
      prepare,
      prepareWhenEqualToRoot,
    } = input;
    if (
      command.kind !== kind ||
      command.createWorkspaceRootIfMissing !== true ||
      !configuredWorkspaceRoot ||
      !prepare
    ) {
      return Effect.void;
    }
    const isWithin = isWorkspaceRootWithin(workspaceRoot, configuredWorkspaceRoot);
    const isEqual = workspaceRootsEqual(workspaceRoot, configuredWorkspaceRoot);
    const shouldPrepare = prepareWhenEqualToRoot ? isWithin || isEqual : isWithin && !isEqual;
    if (!shouldPrepare) {
      return Effect.void;
    }
    return prepare(workspaceRoot).pipe(Effect.retry(WORKSPACE_ROOT_PREPARE_RETRY_SCHEDULE));
  };
  const maybePrepareChatWorkspaceRoot = (
    command: Extract<
      ClientOrchestrationCommand,
      { type: "project.create" | "project.meta.update" }
    >,
    workspaceRoot: string,
  ) =>
    maybePrepareWorkspaceRoot({
      kind: "chat",
      command,
      workspaceRoot,
      configuredWorkspaceRoot: options.chatWorkspaceRoot,
      prepare: options.prepareChatWorkspaceRoot,
      prepareWhenEqualToRoot: false,
    });
  const maybePrepareStudioWorkspaceRoot = (
    command: Extract<
      ClientOrchestrationCommand,
      { type: "project.create" | "project.meta.update" }
    >,
    workspaceRoot: string,
  ) =>
    maybePrepareWorkspaceRoot({
      kind: "studio",
      command,
      workspaceRoot,
      configuredWorkspaceRoot: options.studioWorkspaceRoot,
      prepare: options.prepareStudioWorkspaceRoot,
      prepareWhenEqualToRoot: true,
    });
  const maybePrepareGroupWorkspaceRoot = (
    command: Extract<
      ClientOrchestrationCommand,
      { type: "project.create" | "project.meta.update" }
    >,
    workspaceRoot: string,
  ) =>
    maybePrepareWorkspaceRoot({
      kind: "group",
      command,
      workspaceRoot,
      configuredWorkspaceRoot: options.groupsWorkspaceRoot,
      prepare: options.prepareGroupWorkspaceRoot,
      prepareWhenEqualToRoot: false,
    });

  const deferredPrepareWorkspaceRoot = (
    command: Extract<
      ClientOrchestrationCommand,
      { type: "project.create" | "project.meta.update" }
    >,
    workspaceRoot: string,
  ): Effect.Effect<void, E> =>
    Effect.all(
      [
        maybePrepareChatWorkspaceRoot(command, workspaceRoot),
        maybePrepareStudioWorkspaceRoot(command, workspaceRoot),
        maybePrepareGroupWorkspaceRoot(command, workspaceRoot),
      ],
      { discard: true },
    );

  const canonicalizeAdditionalFolders = (folders: ReadonlyArray<string> | undefined) =>
    folders === undefined
      ? Effect.succeed(undefined)
      : Effect.forEach(folders, (folder) => options.canonicalizeProjectWorkspaceRoot(folder), {
          concurrency: 1,
        });

  return Effect.fnUntraced(function* (input: { readonly command: ClientOrchestrationCommand }) {
    if (input.command.type === "project.create") {
      // Canonicalizing may create an empty root before the decider checks ownership; scaffolding stays deferred until the dispatch is accepted.
      const requestedWorkspaceRoot = yield* resolveGroupWorkspaceRoot({
        kind: input.command.kind,
        title: input.command.title,
        workspaceRoot: input.command.workspaceRoot,
      });
      const workspaceRoot = yield* options.canonicalizeProjectWorkspaceRoot(
        requestedWorkspaceRoot,
        {
          createIfMissing: input.command.createWorkspaceRootIfMissing === true,
        },
      );
      const additionalFolders = yield* canonicalizeAdditionalFolders(
        input.command.additionalFolders,
      );
      const command = {
        ...input.command,
        workspaceRoot,
        ...(additionalFolders !== undefined ? { additionalFolders } : {}),
        createWorkspaceRootIfMissing: input.command.createWorkspaceRootIfMissing === true,
      } satisfies OrchestrationCommand;
      return {
        command,
        prepareWorkspaceRoot: deferredPrepareWorkspaceRoot(input.command, workspaceRoot),
      };
    }

    if (
      input.command.type === "project.meta.update" &&
      (input.command.workspaceRoot !== undefined || input.command.additionalFolders !== undefined)
    ) {
      const additionalFolders = yield* canonicalizeAdditionalFolders(
        input.command.additionalFolders,
      );
      if (input.command.workspaceRoot === undefined) {
        return {
          command: {
            ...input.command,
            ...(additionalFolders !== undefined ? { additionalFolders } : {}),
          } satisfies OrchestrationCommand,
          prepareWorkspaceRoot: null,
        };
      }
      const requestedWorkspaceRoot = yield* resolveGroupWorkspaceRoot({
        kind: input.command.kind,
        title: input.command.title,
        workspaceRoot: input.command.workspaceRoot,
        excludeProjectId: input.command.projectId,
      });
      const workspaceRoot = yield* options.canonicalizeProjectWorkspaceRoot(
        requestedWorkspaceRoot,
        {
          createIfMissing: input.command.createWorkspaceRootIfMissing === true,
        },
      );
      const command = {
        ...input.command,
        workspaceRoot,
        ...(additionalFolders !== undefined ? { additionalFolders } : {}),
        createWorkspaceRootIfMissing: input.command.createWorkspaceRootIfMissing === true,
      } satisfies OrchestrationCommand;
      return {
        command,
        prepareWorkspaceRoot: deferredPrepareWorkspaceRoot(input.command, workspaceRoot),
      };
    }

    if (input.command.type !== "thread.turn.start") {
      return {
        command: input.command as OrchestrationCommand,
        prepareWorkspaceRoot: null,
      };
    }
    const turnStartCommand = input.command;

    const normalizedAttachments = yield* Effect.forEach(
      turnStartCommand.message.attachments,
      (attachment) =>
        Effect.gen(function* () {
          if (attachment.type === "assistant-selection") {
            const attachmentId = createAttachmentId(turnStartCommand.threadId);
            if (!attachmentId) {
              return yield* Effect.fail(new Error("Failed to create a safe attachment id."));
            }

            return {
              type: "assistant-selection" as const,
              id: attachmentId,
              assistantMessageId: attachment.assistantMessageId,
              text: attachment.text,
            };
          }

          return attachment;
        }),
      { concurrency: 1 },
    );

    return {
      command: {
        ...turnStartCommand,
        message: {
          ...turnStartCommand.message,
          attachments: normalizedAttachments,
        },
      } satisfies OrchestrationCommand,
      prepareWorkspaceRoot: null,
    };
  });
}
