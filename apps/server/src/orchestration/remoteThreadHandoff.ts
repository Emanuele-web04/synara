// Coordinates a transcript copy through verified execution connections.
// The destination's orchestration transaction owns creation and its retry receipt.
import { createHash } from "node:crypto";
import {
  CommandId,
  MessageId,
  ModelSelection,
  REMOTE_THREAD_HANDOFF_CAPABILITY,
  REMOTE_THREAD_HANDOFF_COMMAND_PREFIX,
  REMOTE_THREAD_HANDOFF_GIT_CHUNK_BYTES,
  REMOTE_THREAD_HANDOFF_MAX_BYTES,
  REMOTE_THREAD_HANDOFF_VALIDATION_ERROR_CODE,
  RemoteThreadHandoffResult,
  RemoteThreadHandoffTranscript,
  RemoteThreadHandoffWorkspaceResult,
  ThreadId,
  WS_METHODS,
  WsRpcError,
  type EnvironmentId,
  type OrchestrationCommand,
  type RemoteThreadHandoffInput,
  type RemoteThreadHandoffIntent,
  type RemoteThreadHandoffReceiveInput,
  type RemoteThreadHandoffSource,
  type RemoteThreadHandoffWorkspaceInput,
} from "@synara/contracts";
import {
  resolveModelSelectionInstanceId,
  resolveProviderInstance,
} from "@synara/shared/providerInstances";
import { Effect, Option, Schema, type FileSystem } from "effect";
import { resolveAgentGatewayTarget } from "../agentGateway/targetResolver";
import type { ServerEnvironmentShape } from "../environment/Services/ServerEnvironment";
import type { GitCoreShape } from "../git/Services/GitCore";
import { controllerProtocol } from "../hostConnections/dialer";
import type { HostConnectionRegistry } from "../hostConnections/registry";
import { RemoteUnaryRpcError } from "../hostConnections/unaryRpc";
import { CurrentManagedAttachmentPrincipal } from "../managedAttachmentPrincipal";
import type { OrchestrationCommandReceiptRepositoryShape } from "../persistence/Services/OrchestrationCommandReceipts";
import { ensureProviderEnabled } from "../provider/enabledProviderAdapter";
import type { ProviderDiscoveryServiceShape } from "../provider/Services/ProviderDiscoveryService";
import type { ServerSettingsShape } from "../serverSettings";
import { requireWsOwnerSession } from "../wsOwnerAuthorization";
import { hasMachineLocalPromptContext } from "./handoff";
import { makeRemoteHandoffWorkspace, type HandoffWorktree } from "./remoteHandoffWorkspace";
import type { ProjectionSnapshotQueryShape } from "./Services/ProjectionSnapshotQuery";

const NullableHandoffResult = Schema.NullOr(RemoteThreadHandoffResult);
const digest = (fields: ReadonlyArray<string | null>) =>
  createHash("sha256").update(JSON.stringify(fields)).digest("hex");
const refused = (message: string) => new WsRpcError({ message, retryable: false });
const invalidDestination = (message: string) =>
  new WsRpcError({ message, code: REMOTE_THREAD_HANDOFF_VALIDATION_ERROR_CODE, retryable: false });
type ControllerScope = NonNullable<RemoteThreadHandoffInput["controllerScope"]>;
type PeerCall = (tag: string, payload: unknown) => Effect.Effect<unknown, WsRpcError>;

const SOURCE_SETTLE_POLL = "100 millis";
/** Bounded window that covers a provider session restart between turns. */
export const SOURCE_SETTLE_ATTEMPTS = 30;

/**
 * A provider session is restarted between turns, so a settled conversation
 * briefly reports its session as "starting" with no active turn and reads as
 * busy. A handoff started the moment a turn ends must wait that out instead of
 * telling the owner a finished conversation is still working. A conversation
 * with real work in flight stays busy past the window and is still refused.
 */
export const awaitSettledTranscript = <A extends { readonly status: string }, E, R>(
  read: () => Effect.Effect<A, E, R>,
): Effect.Effect<A, E, R> =>
  Effect.gen(function* () {
    let result = yield* read();
    for (let attempt = 1; attempt < SOURCE_SETTLE_ATTEMPTS && result.status === "busy"; attempt++) {
      yield* Effect.sleep(SOURCE_SETTLE_POLL);
      result = yield* read();
    }
    return result;
  });

const handoffCommandId = (handoff: RemoteThreadHandoffIntent, owner: string) =>
  CommandId.makeUnsafe(
    REMOTE_THREAD_HANDOFF_COMMAND_PREFIX +
      digest([owner, handoff.destination.environmentId, handoff.operationId.toLowerCase()]),
  );

const handoffThreadId = (handoff: RemoteThreadHandoffIntent, owner: string) =>
  ThreadId.makeUnsafe(
    "handoff-" +
      digest([
        handoffCommandId(handoff, owner),
        handoff.mode ?? "workspace",
        handoff.source.environmentId,
        handoff.source.threadId,
        handoff.destination.projectId,
        handoff.destination.model?.provider ?? null,
        handoff.destination.model?.model ?? null,
        handoff.destination.model?.instanceId ?? null,
      ]),
  );
const getPeerPrincipal = Effect.gen(function* () {
  const principal = yield* CurrentManagedAttachmentPrincipal;
  if (!principal.ownerId.startsWith("remote-device:"))
    return yield* refused("An authenticated paired computer is required.");
  return principal.ownerId;
});

const sameSource = (left: RemoteThreadHandoffSource, right: RemoteThreadHandoffSource) =>
  left.environmentId === right.environmentId && left.threadId === right.threadId;

/** JSON encoding can enlarge otherwise eligible text through escaping. Check before any send. */
function validateTranscript(
  transcript: RemoteThreadHandoffTranscript,
  source: RemoteThreadHandoffSource,
) {
  if (!sameSource(transcript.source, source)) {
    return Effect.fail(refused("The source returned a different conversation."));
  }
  if (Buffer.byteLength(JSON.stringify(transcript)) > REMOTE_THREAD_HANDOFF_MAX_BYTES) {
    return Effect.fail(refused("The full conversation exceeds the handoff size limit."));
  }
  if (
    !transcript.messages.some(({ text }) => text.trim().length > 0) ||
    new Set(transcript.messages.map(({ messageId }) => messageId)).size !==
      transcript.messages.length
  ) {
    return Effect.fail(refused("The source returned an invalid conversation transcript."));
  }
  if (
    transcript.messages.some(
      ({ role, text, messageId }) =>
        role === "user" && hasMachineLocalPromptContext(text, messageId),
    )
  ) {
    return Effect.fail(
      refused("The source conversation contains references tied to its computer."),
    );
  }
  return Effect.void;
}

export function makeRemoteThreadHandoffHandlers<E, ReadyE, R>(input: {
  readonly environment: ServerEnvironmentShape;
  readonly registry: HostConnectionRegistry;
  readonly projection: Pick<
    ProjectionSnapshotQueryShape,
    "readThreadForRemoteHandoff" | "getProjectShellById" | "getThreadShellById"
  >;
  readonly receipts: OrchestrationCommandReceiptRepositoryShape;
  readonly discovery: ProviderDiscoveryServiceShape;
  readonly settings: ServerSettingsShape;
  readonly fileSystem: Pick<FileSystem.FileSystem, "stat">;
  readonly git: GitCoreShape;
  readonly stateDir: string;
  readonly worktreesDir: string;
  readonly awaitReady: Effect.Effect<void, ReadyE>;
  readonly readAccountBinding: () => Promise<
    Pick<ControllerScope, "accountAuthority" | "userId" | "organizationId"> | undefined
  >;
  readonly isPairedHost: (environmentId: EnvironmentId, hostId: string) => Promise<boolean>;
  readonly dispatch: (command: OrchestrationCommand) => Effect.Effect<unknown, E, R>;
}) {
  const getEnvironment = Effect.gen(function* () {
    const descriptor = yield* input.environment.getDescriptor;
    if (!descriptor.capabilities.remoteConnections)
      return yield* refused(
        descriptor.capabilities.remoteUnavailableReason ?? "Remote connections are unavailable.",
      );
    yield* input.awaitReady;
    return descriptor.environmentId;
  });

  const exportTranscript = (source: RemoteThreadHandoffSource, local: EnvironmentId) =>
    Effect.gen(function* () {
      if (source.environmentId !== local)
        return yield* refused("The source computer does not match.");
      const read = yield* awaitSettledTranscript(() =>
        input.projection.readThreadForRemoteHandoff(source.threadId),
      );
      if (read.status !== "ready") {
        return yield* refused(
          {
            missing: "The source conversation was not found.",
            busy: "The source conversation still has a turn or interaction in progress.",
            empty: "The source conversation has no text to hand off.",
            oversized: "The full conversation exceeds the handoff size limit.",
            unsupported:
              "Handoff requires a text-only conversation without attachments, references tied to the source computer, or imported provider history.",
          }[read.status],
        );
      }
      const transcript = { source, ...read.transcript };
      yield* validateTranscript(transcript, source);
      return transcript;
    });

  const projectForDestination = (handoff: RemoteThreadHandoffIntent) =>
    Effect.gen(function* () {
      const project = yield* input.projection.getProjectShellById(handoff.destination.projectId);
      if (Option.isNone(project) || project.value.kind !== "project")
        return yield* invalidDestination(
          "The destination project was not found or is not a regular project.",
        );
      const workspace = yield* input.fileSystem
        .stat(project.value.workspaceRoot)
        .pipe(Effect.option);
      if (Option.isNone(workspace) || workspace.value.type !== "Directory")
        return yield* invalidDestination(
          "The destination project's folder is unavailable on this computer.",
        );
      const target = handoff.destination.model
        ? yield* Schema.decodeUnknownEffect(ModelSelection)(handoff.destination.model)
        : project.value.defaultModelSelection;
      if (target === null)
        return yield* invalidDestination(
          "Choose a destination provider and model or set the destination project's default.",
        );
      const settings = yield* input.settings.getSettings;
      const instanceId = resolveModelSelectionInstanceId(target);
      const instance = resolveProviderInstance(settings, { provider: target.provider, instanceId });
      yield* ensureProviderEnabled(target.provider, input.settings).pipe(
        Effect.mapError((error) => invalidDestination(error.message)),
      );
      if (!instance?.enabled)
        return yield* invalidDestination(
          "The destination provider instance is missing or disabled.",
        );
      return { cwd: project.value.workspaceRoot, target: { ...target, instanceId } };
    });

  const receive = (
    request: RemoteThreadHandoffReceiveInput,
    local: EnvironmentId,
    owner: string,
    prepareWorktree?: (cwd: string) => Effect.Effect<HandoffWorktree, WsRpcError>,
  ) =>
    Effect.gen(function* () {
      const { handoff, transcript } = request;
      const { source, destination, operationId } = handoff;
      if (destination.environmentId !== local || source.environmentId === local)
        return yield* refused("The handoff must target this computer from a different computer.");

      // The operation ID reserves one intent per authenticated peer and destination.
      const commandId = handoffCommandId(handoff, owner);
      const threadId = handoffThreadId(handoff, owner);
      const result = {
        operationId,
        environmentId: local,
        projectId: destination.projectId,
        threadId,
      };
      const readReceipt = () =>
        Effect.gen(function* () {
          const receipt = yield* input.receipts.getByCommandId({ commandId });
          if (Option.isNone(receipt)) return null;
          if (receipt.value.aggregateKind !== "thread" || receipt.value.aggregateId !== threadId)
            return yield* invalidDestination(
              "This handoff operation ID was already used with different arguments.",
            );
          if (receipt.value.status === "rejected")
            return yield* invalidDestination(
              "The destination rejected this handoff. Use a new operation ID after resolving the rejection.",
            );
          return result;
        });

      const existing = yield* readReceipt();
      if (existing || transcript === undefined) return existing;
      if (handoff.mode !== "conversation" && !prepareWorktree)
        return yield* refused("A complete workspace transfer is required for this handoff.");
      yield* validateTranscript(transcript, source);

      const project = yield* projectForDestination(handoff);
      const modelSelection = yield* resolveAgentGatewayTarget({
        target: project.target,
        discovery: input.discovery,
        cwd: project.cwd,
      }).pipe(Effect.mapError((error) => invalidDestination(error.message)));
      const worktree = prepareWorktree ? yield* prepareWorktree(project.cwd) : null;

      const dispatched = yield* input
        .dispatch({
          type: "thread.remote-handoff.create",
          commandId,
          threadId,
          projectId: destination.projectId,
          title: transcript.title,
          sourceThreadId: source.threadId,
          sourceEnvironmentId: source.environmentId,
          sourceProvider: transcript.sourceProvider,
          modelSelection,
          envMode: worktree ? "worktree" : "local",
          runtimeMode: "approval-required",
          interactionMode: "default",
          createBranchFlowCompleted: worktree !== null,
          branch: null,
          worktreePath: worktree?.path ?? null,
          ...(worktree
            ? {
                workingDirectory: worktree.workingDirectory,
                associatedWorktreePath: worktree.path,
                associatedWorktreeRef: worktree.commit,
              }
            : {}),
          importedMessages: transcript.messages.map((message, index) => ({
            ...message,
            messageId: MessageId.makeUnsafe(`${threadId}:message:${index}`),
          })),
          createdAt: new Date().toISOString(),
        })
        .pipe(
          Effect.as(result),
          // A concurrent retry may have committed between our receipt read and dispatch.
          Effect.catch((error) =>
            readReceipt().pipe(
              Effect.flatMap((committed) =>
                committed ? Effect.succeed(committed) : Effect.fail(error),
              ),
            ),
          ),
        );
      return dispatched;
    });

  const workspace = makeRemoteHandoffWorkspace({
    stateDir: input.stateDir,
    worktreesDir: input.worktreesDir,
    projection: input.projection,
    receipts: input.receipts,
    git: input.git,
    getCommandId: handoffCommandId,
    getThreadId: handoffThreadId,
    getDestinationRoot: (handoff) =>
      projectForDestination(handoff).pipe(Effect.map(({ cwd }) => cwd)),
    exportTranscript,
    validateTranscript,
    commit: ({ handoff, transcript, local, owner, prepareWorktree }) =>
      receive({ handoff, transcript }, local, owner, prepareWorktree).pipe(
        Effect.flatMap((result) => confirmDestination(handoff, result)),
      ),
  });

  // Capture an exact registry relationship before making any calls, including a
  // source read. An account switch or reconnect under a replacement trust must fail.
  const remotePeer = (environmentId: EnvironmentId, expectedHostId?: string) =>
    Effect.gen(function* () {
      const hosts = input.registry
        .list()
        .filter(
          (host) =>
            host.environmentId === environmentId &&
            (expectedHostId === undefined || host.hostId === expectedHostId),
        );
      const host = hosts.length === 1 ? hosts[0] : undefined;
      const lifetime = host && input.registry.connectionSignal(host.hostId);
      if (
        !host ||
        host.executionScope?.environmentId !== environmentId ||
        !lifetime ||
        lifetime.aborted
      )
        return yield* refused(
          "Connect the exact source and destination computers before handing off.",
        );
      const generation = input.registry.lifecycleGeneration;
      return { hostId: host.hostId, generation, lifetime };
    });

  const assertCurrent = (peer: { hostId: string; generation: number; lifetime: AbortSignal }) =>
    Effect.gen(function* () {
      if (
        peer.lifetime.aborted ||
        input.registry.lifecycleGeneration !== peer.generation ||
        input.registry.connectionSignal(peer.hostId) !== peer.lifetime
      ) {
        return yield* refused(
          "A computer connection changed during handoff. Reconnect and use the same operation ID.",
        );
      }
    });

  const connectionFailure = (error: unknown) =>
    error instanceof RemoteUnaryRpcError &&
    error.code === REMOTE_THREAD_HANDOFF_VALIDATION_ERROR_CODE
      ? invalidDestination(error.message)
      : new WsRpcError({
          message: error instanceof Error ? error.message : "The remote handoff connection failed.",
        });
  const withPeer = <A, E, R>(
    peer: Effect.Success<ReturnType<typeof remotePeer>> | null,
    use: (call: PeerCall | null) => Effect.Effect<A, E, R>,
  ) =>
    peer === null
      ? use(null)
      : Effect.acquireUseRelease(
          assertCurrent(peer).pipe(
            Effect.andThen(
              Effect.tryPromise({
                try: (signal) =>
                  input.registry.openUnarySession(
                    peer.hostId,
                    controllerProtocol,
                    AbortSignal.any([signal, peer.lifetime]),
                    REMOTE_THREAD_HANDOFF_CAPABILITY,
                  ),
                catch: connectionFailure,
              }),
            ),
          ),
          (session) =>
            use((tag, payload) =>
              assertCurrent(peer).pipe(
                Effect.andThen(
                  Effect.tryPromise({
                    try: (signal) =>
                      session.call(tag, payload, AbortSignal.any([signal, peer.lifetime])),
                    catch: connectionFailure,
                  }),
                ),
                Effect.tap(() => assertCurrent(peer)),
              ),
            ),
          (session) => Effect.sync(session.close),
        );

  const assertControllerScope = (
    handoff: RemoteThreadHandoffIntent,
    expected: ControllerScope | undefined,
  ) =>
    Effect.gen(function* () {
      if (!expected) return;
      const actual = yield* Effect.tryPromise({
        try: input.readAccountBinding,
        catch: connectionFailure,
      });
      if (
        !actual ||
        actual.accountAuthority !== expected.accountAuthority ||
        actual.userId !== expected.userId ||
        actual.organizationId !== expected.organizationId
      )
        return yield* refused("The controller account changed. Select the destination again.");
      for (const [environmentId, expectedHost] of [
        [handoff.source.environmentId, expected.sourceHostId],
        [handoff.destination.environmentId, expected.destinationHostId],
      ] as const) {
        if (
          expectedHost !== undefined &&
          !(yield* Effect.tryPromise({
            try: () => input.isPairedHost(environmentId, expectedHost),
            catch: connectionFailure,
          }))
        ) {
          return yield* refused(
            "A selected computer's pairing changed. Select the destination again.",
          );
        }
      }
    });

  const workspaceRequest = (
    handoff: RemoteThreadHandoffIntent,
    local: EnvironmentId,
    call: PeerCall | null,
    request: RemoteThreadHandoffWorkspaceInput["request"],
  ) =>
    call
      ? call(WS_METHODS.remoteThreadHandoffWorkspace, { handoff, request }).pipe(
          Effect.flatMap(Schema.decodeUnknownEffect(RemoteThreadHandoffWorkspaceResult)),
          Effect.mapError((error) =>
            error instanceof WsRpcError
              ? error
              : refused("A computer returned an invalid workspace handoff reply."),
          ),
        )
      : workspace.execute({ handoff, request }, local, "local-owner");

  // The controller relays each bounded chunk directly between peer sessions.
  // The destination owns the persisted byte offset and verifies the final digest.
  const transferWorkspace = (
    handoff: RemoteThreadHandoffIntent,
    local: EnvironmentId,
    source: PeerCall | null,
    destination: PeerCall | null,
    beforeCommit: Effect.Effect<void, WsRpcError>,
  ) =>
    Effect.gen(function* () {
      const fetch = (request: RemoteThreadHandoffWorkspaceInput["request"]) =>
        workspaceRequest(handoff, local, source, request);
      const send = (request: RemoteThreadHandoffWorkspaceInput["request"]) =>
        workspaceRequest(handoff, local, destination, request);
      const base = yield* send({ kind: "destination-base" });
      if (base.kind !== "base")
        return yield* refused("The destination did not identify its Git workspace.");
      const exported = yield* fetch({
        kind: "source-snapshot",
        baseCommit: base.baseCommit,
        baseCandidates: base.baseCandidates,
      });
      if (exported.kind !== "snapshot")
        return yield* refused("The source did not return a Git workspace snapshot.");
      const { snapshot } = exported;
      if (
        snapshot.destinationHead !== base.baseCommit ||
        !base.baseCandidates.includes(snapshot.artifact.baseCommit)
      )
        return yield* refused("The source workspace snapshot has a different Git base.");
      yield* validateTranscript(snapshot.transcript, handoff.source);
      const start = yield* send({ kind: "destination-start", snapshot });
      const { artifact } = snapshot;
      if (start.kind !== "offset" || start.offset > artifact.bytes)
        return yield* refused("The destination returned an invalid workspace offset.");
      let offset = start.offset;
      while (offset < artifact.bytes) {
        const chunk = yield* fetch({ kind: "source-chunk", baseCommit: base.baseCommit, offset });
        if (chunk.kind !== "chunk" || chunk.offset !== offset)
          return yield* refused("The source returned the wrong workspace chunk.");
        const expected =
          offset + Math.min(REMOTE_THREAD_HANDOFF_GIT_CHUNK_BYTES, artifact.bytes - offset);
        if (Buffer.byteLength(chunk.data, "base64") !== expected - offset)
          return yield* refused("The source returned an incomplete workspace chunk.");
        const acknowledged = yield* send({
          kind: "destination-chunk",
          digest: artifact.sha256,
          offset,
          data: chunk.data,
        });
        if (acknowledged.kind !== "offset" || acknowledged.offset !== expected)
          return yield* refused("The destination did not accept the complete workspace chunk.");
        offset = expected;
      }
      yield* beforeCommit;
      const confirmed = yield* send({ kind: "destination-commit", digest: artifact.sha256 });
      if (confirmed.kind !== "complete")
        return yield* refused("The destination did not confirm the workspace handoff.");
      const result = yield* confirmDestination(handoff, confirmed.result);
      yield* fetch({ kind: "source-release", baseCommit: base.baseCommit }).pipe(
        Effect.timeout("3 seconds"),
        Effect.ignore,
      );
      return result;
    });

  return {
    reapWorkspace: workspace.reap,
    handoff: (request: RemoteThreadHandoffInput) =>
      Effect.gen(function* () {
        yield* requireWsOwnerSession;
        const principal = yield* CurrentManagedAttachmentPrincipal;
        if (principal.ownerId.startsWith("remote-device:"))
          return yield* refused("Run the handoff on the controller computer.");
        const { controllerScope, ...intent } = request;
        const handoff: RemoteThreadHandoffIntent = { ...intent, mode: intent.mode ?? "workspace" };
        yield* assertControllerScope(handoff, controllerScope);
        const authorityGeneration = input.registry.lifecycleGeneration;
        const local = yield* getEnvironment;
        const { source, destination } = handoff;
        if (source.environmentId === destination.environmentId)
          return yield* refused("Choose a different computer for the handoff.");
        if (
          (source.environmentId === local && controllerScope?.sourceHostId !== undefined) ||
          (destination.environmentId === local && controllerScope?.destinationHostId !== undefined)
        )
          return yield* refused("The selected conversation or project changed computers.");
        const destinationPeer =
          destination.environmentId === local
            ? null
            : yield* remotePeer(destination.environmentId, controllerScope?.destinationHostId);
        return yield* withPeer(destinationPeer, (destinationCall) =>
          Effect.gen(function* () {
            const receiveAtDestination = (request: RemoteThreadHandoffReceiveInput) =>
              destinationCall === null
                ? receive(request, local, "local-owner")
                : destinationCall(WS_METHODS.remoteThreadHandoffReceive, request).pipe(
                    Effect.flatMap(Schema.decodeUnknownEffect(NullableHandoffResult)),
                  );
            const existing = yield* receiveAtDestination({ handoff });
            if (existing) return yield* confirmDestination(handoff, existing);
            const sourcePeer =
              source.environmentId === local
                ? null
                : yield* remotePeer(source.environmentId, controllerScope?.sourceHostId);
            const beforeCommit = Effect.gen(function* () {
              yield* assertControllerScope(handoff, controllerScope);
              if (authorityGeneration !== input.registry.lifecycleGeneration)
                return yield* refused(
                  "The controller account changed during handoff. Reconnect and retry.",
                );
              if (sourcePeer) yield* assertCurrent(sourcePeer);
              if (destinationPeer) yield* assertCurrent(destinationPeer);
            });
            return yield* withPeer(sourcePeer, (sourceCall) =>
              Effect.gen(function* () {
                if (handoff.mode !== "conversation")
                  return yield* transferWorkspace(
                    handoff,
                    local,
                    sourceCall,
                    destinationCall,
                    beforeCommit,
                  );
                const transcript =
                  sourceCall === null
                    ? yield* exportTranscript(source, local)
                    : yield* sourceCall(WS_METHODS.remoteThreadHandoffExport, source).pipe(
                        Effect.flatMap(Schema.decodeUnknownEffect(RemoteThreadHandoffTranscript)),
                      );
                yield* validateTranscript(transcript, source);
                yield* beforeCommit;
                const result = yield* receiveAtDestination({ handoff, transcript });
                return yield* confirmDestination(handoff, result);
              }),
            );
          }),
        );
      }).pipe(
        Effect.timeoutOrElse({
          duration: "5 minutes",
          onTimeout: () =>
            Effect.fail(
              new WsRpcError({
                message:
                  "The handoff timed out before confirmation. Retry with the same operation ID.",
                retryable: true,
              }),
            ),
        }),
      ),
    exportToPeer: (source: RemoteThreadHandoffSource) =>
      Effect.gen(function* () {
        yield* getPeerPrincipal;
        return yield* exportTranscript(source, yield* getEnvironment);
      }),
    receiveFromPeer: (request: RemoteThreadHandoffReceiveInput) =>
      Effect.gen(function* () {
        const peer = yield* getPeerPrincipal;
        return yield* receive(request, yield* getEnvironment, peer);
      }),
    workspaceFromPeer: (request: RemoteThreadHandoffWorkspaceInput) =>
      Effect.gen(function* () {
        const peer = yield* getPeerPrincipal;
        return yield* workspace.execute(request, yield* getEnvironment, peer);
      }),
  };
}

function confirmDestination(
  handoff: RemoteThreadHandoffInput,
  result: RemoteThreadHandoffResult | null,
) {
  return result &&
    result.operationId === handoff.operationId &&
    result.environmentId === handoff.destination.environmentId &&
    result.projectId === handoff.destination.projectId
    ? Effect.succeed(result)
    : Effect.fail(refused("The destination returned an unexpected handoff result."));
}
