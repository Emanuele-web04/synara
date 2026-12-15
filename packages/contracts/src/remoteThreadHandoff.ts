// Conversation and bounded Git artifact transfer through a verified controller.
// Peer requests refer only to scoped operations and portable artifact metadata.
import { Schema } from "effect";
import {
  EnvironmentId,
  IsoDateTime,
  MessageId,
  NonNegativeInt,
  ProjectId,
  ThreadId,
  TrimmedNonEmptyString,
} from "./baseSchemas";
import { MessageDispatchOrigin, PersistedProviderKind, ProviderKind } from "./orchestration";
import { ProviderInstanceId } from "./providerInstance";

export const REMOTE_THREAD_HANDOFF_CAPABILITY = "orchestration.remote-thread-handoff-v2";
export const REMOTE_THREAD_HANDOFF_MAX_MESSAGES = 1_000;
// This includes JSON escapes and leaves room inside the bridge's 2 MiB request cap.
export const REMOTE_THREAD_HANDOFF_MAX_BYTES = 512 * 1024;
export const REMOTE_THREAD_HANDOFF_COMMAND_PREFIX = "server:remote-thread-handoff:";
export const REMOTE_THREAD_HANDOFF_VALIDATION_ERROR_CODE = "REMOTE_THREAD_HANDOFF_VALIDATION";
export const REMOTE_THREAD_HANDOFF_GIT_MAX_BYTES = 32 * 1024 * 1024;
export const REMOTE_THREAD_HANDOFF_GIT_CHUNK_BYTES = 512 * 1024;

const EnvironmentKey = EnvironmentId.check(Schema.isMaxLength(256));
const ThreadKey = ThreadId.check(Schema.isMaxLength(256));
const ProjectKey = ProjectId.check(Schema.isMaxLength(256));

export const RemoteThreadHandoffSource = Schema.Struct({
  environmentId: EnvironmentKey,
  threadId: ThreadKey,
});
export type RemoteThreadHandoffSource = typeof RemoteThreadHandoffSource.Type;

const RemoteThreadHandoffIntent = Schema.Struct({
  operationId: Schema.String.check(Schema.isUUID(undefined)),
  mode: Schema.optional(Schema.Literals(["workspace", "conversation"])),
  source: RemoteThreadHandoffSource,
  destination: Schema.Struct({
    environmentId: EnvironmentKey,
    projectId: ProjectKey,
    // Omit to use the destination project's configured model selection.
    model: Schema.optional(
      Schema.Struct({
        provider: ProviderKind,
        model: TrimmedNonEmptyString.check(Schema.isMaxLength(256)),
        instanceId: Schema.optional(ProviderInstanceId.check(Schema.isMaxLength(256))),
      }),
    ),
  }),
});
export type RemoteThreadHandoffIntent = typeof RemoteThreadHandoffIntent.Type;
export const RemoteThreadHandoffInput = Schema.Struct({
  ...RemoteThreadHandoffIntent.fields,
  controllerScope: Schema.optional(
    Schema.Struct({
      accountAuthority: TrimmedNonEmptyString.check(Schema.isMaxLength(1024)),
      userId: TrimmedNonEmptyString.check(Schema.isMaxLength(256)),
      organizationId: TrimmedNonEmptyString.check(Schema.isMaxLength(256)),
      sourceHostId: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(256))),
      destinationHostId: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(256))),
    }),
  ),
});
export type RemoteThreadHandoffInput = typeof RemoteThreadHandoffInput.Type;

export const RemoteThreadHandoffResult = Schema.Struct({
  operationId: RemoteThreadHandoffInput.fields.operationId,
  environmentId: EnvironmentKey,
  projectId: ProjectKey,
  threadId: ThreadKey,
});
export type RemoteThreadHandoffResult = typeof RemoteThreadHandoffResult.Type;

export const RemoteThreadHandoffTranscript = Schema.Struct({
  source: RemoteThreadHandoffSource,
  title: TrimmedNonEmptyString,
  sourceProvider: PersistedProviderKind,
  messages: Schema.Array(
    Schema.Struct({
      messageId: MessageId,
      role: Schema.Literals(["user", "assistant"]),
      text: Schema.String,
      dispatchOrigin: Schema.optional(MessageDispatchOrigin),
      createdAt: IsoDateTime,
      updatedAt: IsoDateTime,
    }),
  ).check(Schema.isMinLength(1), Schema.isMaxLength(REMOTE_THREAD_HANDOFF_MAX_MESSAGES)),
});
export type RemoteThreadHandoffTranscript = typeof RemoteThreadHandoffTranscript.Type;

export const RemoteThreadHandoffReceiveInput = Schema.Struct({
  handoff: RemoteThreadHandoffIntent,
  // A receipt-only check can recover a committed result without contacting the source again.
  transcript: Schema.optional(RemoteThreadHandoffTranscript),
});
export type RemoteThreadHandoffReceiveInput = typeof RemoteThreadHandoffReceiveInput.Type;

const GitObjectId = Schema.String.check(Schema.isPattern(/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/u));
const GitBaseCandidates = Schema.Array(GitObjectId).check(
  Schema.isMinLength(1),
  Schema.isMaxLength(64),
);
const ArtifactDigest = Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/u));
const ArtifactOffset = NonNegativeInt.check(
  Schema.isLessThanOrEqualTo(REMOTE_THREAD_HANDOFF_GIT_MAX_BYTES),
);
const ArtifactChunk = Schema.String.check(
  Schema.isMaxLength(Math.ceil(REMOTE_THREAD_HANDOFF_GIT_CHUNK_BYTES / 3) * 4),
);
export const RemoteThreadHandoffGitArtifact = Schema.Struct({
  baseCommit: GitObjectId,
  headCommit: GitObjectId,
  indexCommit: GitObjectId,
  worktreeCommit: GitObjectId,
  bytes: ArtifactOffset.check(Schema.isGreaterThan(0)),
  sha256: ArtifactDigest,
});
export type RemoteThreadHandoffGitArtifact = typeof RemoteThreadHandoffGitArtifact.Type;

export const RemoteThreadHandoffWorkspaceSnapshot = Schema.Struct({
  artifact: RemoteThreadHandoffGitArtifact,
  transcript: RemoteThreadHandoffTranscript,
  relativeDirectory: Schema.String.check(Schema.isMaxLength(1024)),
  destinationHead: GitObjectId,
});
export type RemoteThreadHandoffWorkspaceSnapshot = typeof RemoteThreadHandoffWorkspaceSnapshot.Type;

export const RemoteThreadHandoffWorkspaceInput = Schema.Struct({
  handoff: RemoteThreadHandoffIntent,
  request: Schema.Union([
    Schema.Struct({ kind: Schema.Literal("destination-base") }),
    Schema.Struct({
      kind: Schema.Literal("source-snapshot"),
      baseCommit: GitObjectId,
      baseCandidates: GitBaseCandidates,
    }),
    Schema.Struct({
      kind: Schema.Literal("source-chunk"),
      baseCommit: GitObjectId,
      offset: ArtifactOffset,
    }),
    Schema.Struct({ kind: Schema.Literal("source-release"), baseCommit: GitObjectId }),
    Schema.Struct({
      kind: Schema.Literal("destination-start"),
      snapshot: RemoteThreadHandoffWorkspaceSnapshot,
    }),
    Schema.Struct({
      kind: Schema.Literal("destination-chunk"),
      digest: ArtifactDigest,
      offset: ArtifactOffset,
      data: ArtifactChunk,
    }),
    Schema.Struct({ kind: Schema.Literal("destination-commit"), digest: ArtifactDigest }),
  ]),
});
export type RemoteThreadHandoffWorkspaceInput = typeof RemoteThreadHandoffWorkspaceInput.Type;

export const RemoteThreadHandoffWorkspaceResult = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("base"),
    baseCommit: GitObjectId,
    baseCandidates: GitBaseCandidates,
  }),
  Schema.Struct({
    kind: Schema.Literal("snapshot"),
    snapshot: RemoteThreadHandoffWorkspaceSnapshot,
  }),
  Schema.Struct({ kind: Schema.Literal("chunk"), offset: ArtifactOffset, data: ArtifactChunk }),
  Schema.Struct({ kind: Schema.Literal("offset"), offset: ArtifactOffset }),
  Schema.Struct({ kind: Schema.Literal("complete"), result: RemoteThreadHandoffResult }),
  Schema.Struct({ kind: Schema.Literal("released") }),
]);
export type RemoteThreadHandoffWorkspaceResult = typeof RemoteThreadHandoffWorkspaceResult.Type;
