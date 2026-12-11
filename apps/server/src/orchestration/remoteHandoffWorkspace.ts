// Source Git capture, resumable peer staging, and destination worktree
// ownership for cross-computer conversation handoff.
import { createHash } from "node:crypto";
import * as fs from "node:fs/promises";
import path from "node:path";
import {
  RemoteThreadHandoffWorkspaceSnapshot,
  REMOTE_THREAD_HANDOFF_VALIDATION_ERROR_CODE,
  WsRpcError,
  type CommandId,
  type EnvironmentId,
  type RemoteThreadHandoffIntent,
  type RemoteThreadHandoffResult,
  type RemoteThreadHandoffSource,
  type RemoteThreadHandoffTranscript,
  type RemoteThreadHandoffWorkspaceInput,
  type RemoteThreadHandoffWorkspaceResult,
  type ThreadId,
} from "@synara/contracts";
import { Effect, Option, Schema } from "effect";
import { resolveThreadWorkspaceCwd } from "../checkpointing/Utils";
import {
  captureRemoteHandoffGit,
  cleanupRemoteHandoffGit,
  describeRemoteHandoffGitDestination,
  readRemoteHandoffGitOwnership,
  restoreRemoteHandoffGit,
} from "../git/remoteHandoffGit";
import { GitCore, type GitCoreShape } from "../git/Services/GitCore";
import { GitCommandError } from "../git/Errors";
import type { OrchestrationCommandReceiptRepositoryShape } from "../persistence/Services/OrchestrationCommandReceipts";
import { makeRemoteHandoffStaging } from "./remoteHandoffStaging";
import type { ProjectionSnapshotQueryShape } from "./Services/ProjectionSnapshotQuery";

const refused = (message: string) => new WsRpcError({ message, retryable: false });
const newOperation = (message: string) =>
  new WsRpcError({ message, code: REMOTE_THREAD_HANDOFF_VALIDATION_ERROR_CODE, retryable: false });
const signature = (value: unknown) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");

export interface HandoffWorktree {
  readonly path: string;
  readonly workingDirectory: string | null;
  readonly commit: string;
}

// Keep directory routing portable even for a chat started inside a monorepo.
const portableDirectory = (value: string) =>
  value === "" ||
  value
    .split("/")
    .every(
      (part) =>
        part !== "." &&
        part !== ".." &&
        part.toLowerCase() !== ".git" &&
        part.length > 0 &&
        !/[\\:\u0000-\u001f]/u.test(part),
    );
const canonical = (file: string) =>
  Effect.tryPromise({
    try: () => fs.realpath(file),
    catch: () => refused("The conversation's working folder is unavailable."),
  });

export function makeRemoteHandoffWorkspace<E, R>(input: {
  readonly stateDir: string;
  readonly worktreesDir: string;
  readonly projection: Pick<
    ProjectionSnapshotQueryShape,
    "getProjectShellById" | "getThreadShellById"
  >;
  readonly receipts: OrchestrationCommandReceiptRepositoryShape;
  readonly git: GitCoreShape;
  readonly getCommandId: (handoff: RemoteThreadHandoffIntent, owner: string) => CommandId;
  readonly getThreadId: (handoff: RemoteThreadHandoffIntent, owner: string) => ThreadId;
  readonly getDestinationRoot: (handoff: RemoteThreadHandoffIntent) => Effect.Effect<string, E, R>;
  readonly exportTranscript: (
    source: RemoteThreadHandoffSource,
    local: EnvironmentId,
  ) => Effect.Effect<RemoteThreadHandoffTranscript, E, R>;
  readonly validateTranscript: (
    transcript: RemoteThreadHandoffTranscript,
    source: RemoteThreadHandoffSource,
  ) => Effect.Effect<void, WsRpcError>;
  readonly commit: (input: {
    handoff: RemoteThreadHandoffIntent;
    transcript: RemoteThreadHandoffTranscript;
    local: EnvironmentId;
    owner: string;
    prepareWorktree: (cwd: string) => Effect.Effect<HandoffWorktree, WsRpcError>;
  }) => Effect.Effect<RemoteThreadHandoffResult, E, R>;
}) {
  const stage = makeRemoteHandoffStaging(
    path.join(input.stateDir, "remote-handoffs"),
    input.worktreesDir,
  );
  const useGit = <A, E>(effect: Effect.Effect<A, E, GitCore>) =>
    effect.pipe(
      Effect.provideService(GitCore, input.git),
      Effect.mapError((error) =>
        error instanceof GitCommandError && error.operation === "RemoteHandoffGit"
          ? error.detail.includes("new operation")
            ? newOperation(error.detail)
            : refused(error.detail)
          : refused("The Git workspace transfer failed."),
      ),
    );

  const sourceWorkspace = (source: RemoteThreadHandoffSource) =>
    Effect.gen(function* () {
      const thread = yield* input.projection.getThreadShellById(source.threadId);
      if (Option.isNone(thread)) return yield* refused("The source conversation was not found.");
      const project = yield* input.projection.getProjectShellById(thread.value.projectId);
      if (Option.isNone(project) || project.value.kind !== "project")
        return yield* refused("Workspace handoff requires a regular Git project.");
      const working = resolveThreadWorkspaceCwd({
        thread: thread.value,
        projects: [project.value],
      });
      if (!working) return yield* refused("The source conversation has no working folder.");
      const cwd = yield* canonical(working);
      const rootResult = yield* input.git
        .execute({
          operation: "remoteHandoff.resolveSourceRoot",
          cwd,
          args: ["rev-parse", "--show-toplevel"],
        })
        .pipe(
          Effect.mapError(() => refused("The source conversation does not use a Git worktree.")),
        );
      const root = yield* canonical(rootResult.stdout.trimEnd());
      const ownedRoot =
        thread.value.envMode === "worktree"
          ? thread.value.worktreePath
          : project.value.workspaceRoot;
      if (!ownedRoot || (yield* canonical(ownedRoot)) !== root)
        return yield* refused(
          "The source project or its assigned worktree must own the Git repository root.",
        );
      const relativeDirectory = path.relative(root, cwd).split(path.sep).join("/");
      if (path.isAbsolute(relativeDirectory) || !portableDirectory(relativeDirectory))
        return yield* refused(
          "The source working folder cannot be represented on another computer.",
        );
      return { root, relativeDirectory, projectId: project.value.id };
    });

  const execute = (
    { handoff, request }: RemoteThreadHandoffWorkspaceInput,
    local: EnvironmentId,
    owner: string,
  ) =>
    Effect.gen(function* () {
      if (
        handoff.mode === "conversation" ||
        handoff.source.environmentId === handoff.destination.environmentId
      )
        return yield* refused("This request is not a cross-computer workspace handoff.");

      const onSource =
        request.kind === "source-snapshot" ||
        request.kind === "source-chunk" ||
        request.kind === "source-release";
      if ((onSource ? handoff.source.environmentId : handoff.destination.environmentId) !== local)
        return yield* refused("The workspace handoff request targets a different computer.");

      if (request.kind === "destination-base") {
        const cwd = yield* input.getDestinationRoot(handoff);
        const base = yield* useGit(describeRemoteHandoffGitDestination({ cwd }));
        return { kind: "base", ...base } as const;
      }

      if (onSource) {
        const key = signature([
          owner,
          input.getCommandId(handoff, owner),
          handoff,
          request.baseCommit,
        ]);
        const source = stage.paths("source", key);
        return yield* stage.locked(
          source,
          Effect.gen(function* () {
            if (request.kind === "source-release") {
              yield* stage.discard(source);
              return { kind: "released" } as const;
            }
            const record = yield* stage.read(source);
            if (request.kind === "source-chunk") {
              if (record?.kind !== "source")
                return yield* refused("The source workspace snapshot has expired.");
              const data = yield* stage.readChunk(
                source,
                request.offset,
                record.snapshot.artifact.bytes,
              );
              return { kind: "chunk", offset: request.offset, data } as const;
            }
            if (record?.kind === "source")
              return { kind: "snapshot", snapshot: record.snapshot } as const;

            const transcript = yield* input.exportTranscript(handoff.source, local);
            const workspace = yield* sourceWorkspace(handoff.source);
            yield* stage.discard(source);
            yield* stage.reserve(source);
            return yield* Effect.gen(function* () {
              const artifact = yield* useGit(
                captureRemoteHandoffGit({
                  cwd: workspace.root,
                  baseCommit: request.baseCommit,
                  baseCandidates: request.baseCandidates,
                  artifactPath: source.artifactPath,
                }),
              );
              const latestTranscript = yield* input.exportTranscript(handoff.source, local);
              const latestWorkspace = yield* sourceWorkspace(handoff.source);
              if (
                signature([transcript, workspace]) !==
                signature([latestTranscript, latestWorkspace])
              )
                return yield* refused(
                  "The source conversation or workspace changed during capture. Retry when it is settled.",
                );
              const snapshot = yield* Schema.decodeUnknownEffect(
                RemoteThreadHandoffWorkspaceSnapshot,
              )({
                artifact,
                transcript,
                relativeDirectory: workspace.relativeDirectory,
                destinationHead: request.baseCommit,
              }).pipe(
                Effect.mapError(() =>
                  refused("The Git workspace exceeds the transfer limit or is unsupported."),
                ),
              );
              yield* stage.write(source, { kind: "source", snapshot });
              return { kind: "snapshot", snapshot } as const;
            }).pipe(Effect.onError(() => stage.discard(source).pipe(Effect.ignore)));
          }),
        );
      }

      const commandId = input.getCommandId(handoff, owner);
      const threadId = input.getThreadId(handoff, owner);
      // One worktree and lock for the receipt's operation ID, including
      // concurrent requests that supply different destination arguments.
      const destination = stage.paths("destination", signature(commandId));
      return yield* stage.locked(
        destination,
        Effect.gen(function* () {
          const record = yield* stage.readDestination(destination, threadId);
          if (request.kind === "destination-start") {
            const { snapshot } = request;
            yield* input.validateTranscript(snapshot.transcript, handoff.source);
            if (!portableDirectory(snapshot.relativeDirectory))
              return yield* refused(
                "The source working folder cannot be represented on this computer.",
              );
            if (record?.kind === "destination") {
              if (signature(record.snapshot) !== signature(snapshot))
                return yield* newOperation(
                  "The original workspace snapshot changed. Start a new handoff operation.",
                );
            } else {
              const workspaceRoot = yield* input.getDestinationRoot(handoff);
              yield* stage.reserve(destination);
              yield* stage.write(destination, {
                kind: "destination",
                snapshot,
                commandId,
                threadId,
                workspaceRoot,
              });
            }
            const offset = yield* stage.artifactSize(destination);
            if (offset > snapshot.artifact.bytes)
              return yield* refused("The staged Git workspace is larger than expected.");
            return { kind: "offset", offset } as const;
          }

          if (record?.kind !== "destination" || record.snapshot.artifact.sha256 !== request.digest)
            return yield* refused("The staged workspace could not be verified. Retry the handoff.");
          const { artifact, transcript, relativeDirectory } = record.snapshot;
          if (request.kind === "destination-chunk") {
            const offset = yield* stage.appendChunk(
              destination,
              request.offset,
              artifact.bytes,
              request.data,
            );
            return { kind: "offset", offset } as const;
          }
          if ((yield* stage.artifactSize(destination)) !== artifact.bytes)
            return yield* refused("The staged workspace is incomplete. Retry the handoff.");

          const result = yield* input.commit({
            handoff,
            transcript,
            local,
            owner,
            prepareWorktree: (cwd) =>
              Effect.gen(function* () {
                if (cwd !== record.workspaceRoot)
                  return yield* newOperation(
                    "The destination project folder changed. Start a new handoff.",
                  );
                const worktreePath = yield* stage.prepareWorktreePath(destination);
                const restored = yield* useGit(
                  restoreRemoteHandoffGit({
                    cwd,
                    artifact,
                    artifactPath: destination.artifactPath,
                    worktreePath,
                    expectedDestinationHead: record.snapshot.destinationHead,
                  }),
                );
                yield* stage.write(destination, { ...record, ownership: restored.ownership });
                const workingDirectory = relativeDirectory
                  ? yield* canonical(
                      path.join(restored.worktreePath, ...relativeDirectory.split("/")),
                    )
                  : null;
                const relative = workingDirectory
                  ? path.relative(restored.worktreePath, workingDirectory)
                  : "";
                if (
                  relative === ".." ||
                  relative.startsWith(`..${path.sep}`) ||
                  path.isAbsolute(relative)
                )
                  return yield* refused(
                    "The destination working folder falls outside the installed worktree.",
                  );
                return {
                  path: restored.worktreePath,
                  workingDirectory,
                  commit: restored.headCommit,
                };
              }),
          });
          yield* stage.discard(destination).pipe(Effect.ignore);
          return { kind: "complete", result } as const;
        }),
      );
    }).pipe(Effect.map((result): RemoteThreadHandoffWorkspaceResult => result));

  const reap = stage.reap((paths, record) =>
    Effect.gen(function* () {
      const receipt = yield* input.receipts.getByCommandId({ commandId: record.commandId });
      if (
        Option.isSome(receipt) &&
        receipt.value.status === "accepted" &&
        receipt.value.aggregateKind === "thread" &&
        receipt.value.aggregateId === record.threadId
      )
        return;
      const ownership =
        record.ownership ??
        (yield* useGit(
          readRemoteHandoffGitOwnership({
            cwd: record.workspaceRoot,
            worktreePath: paths.worktreePath,
            artifactPath: paths.artifactPath,
            artifact: record.snapshot.artifact,
          }),
        ));
      if (ownership)
        yield* useGit(
          cleanupRemoteHandoffGit({
            cwd: record.workspaceRoot,
            worktreePath: paths.worktreePath,
            artifactPath: paths.artifactPath,
            ownership,
          }),
        );
    }),
  );
  return { execute, reap };
}
