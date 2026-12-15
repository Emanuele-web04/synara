import { REMOTE_AGENT_GATEWAY_CAPABILITY } from "./remoteAgentGateway";
import { REMOTE_THREAD_HANDOFF_CAPABILITY } from "./remoteThreadHandoff";
import { Schema } from "effect";

import { NonNegativeInt } from "./baseSchemas";

export const WS_PROTOCOL_EPOCH = 1;
// Revision 2 changes PullRequestCommit.authors to permit name-only authors.
// Revision 3 replaces pullRequests.list and pullRequests.reviewRequestCount with
// githubInbox.list and adds the "rate-limited" PullRequestsUnavailableError reason.
// Keep older revisions out of the compatibility range: a revision-2 client would
// call methods this server no longer serves and could not decode the new error.
export const WS_PROTOCOL_MIN_REVISION = 3;
export const WS_PROTOCOL_MAX_REVISION = 3;
export const WS_BOOTSTRAP_METHOD = "bootstrap.negotiate";
export const WS_BOOTSTRAP_PATH = "/ws/bootstrap";
export const WS_NEGOTIATE_HTTP_PATH = "/ws/negotiate";
export const WS_FEATURE_PATH = "/ws";

// These are protocol budgets, not server implementation details. Keeping the
// browser's desired lease set and server admission on the same values prevents
// prewarming from creating subscriptions the connection can never admit.
export const WS_STREAM_LIMITS = {
  // Reserve eight of the 28 slots for transcripts. A busy Hub can use all
  // twenty general slots for panels, file watches and project events.
  totalPerClient: 28,
  threadPerClient: 8,
} as const;

export const WS_COMPATIBILITY_QUERY = {
  clientBuild: "x-synara-client-build",
  protocolEpoch: "x-synara-protocol-epoch",
  protocolRevision: "x-synara-protocol-revision",
  serverInstanceId: "x-synara-server-instance",
} as const;

/**
 * Feature-socket query flag by which a client declares it sits next to the backend (the
 * desktop app on the backend it spawned) and wants no permessage-deflate: compressing a
 * multi-megabyte snapshot only adds latency over loopback. It can only remove
 * compression; authentication, admission and payload limits do not read it. Servers
 * that predate it ignore it, and clients that omit it keep compression.
 */
export const WS_FEATURE_UNCOMPRESSED_QUERY = {
  name: "x-synara-uncompressed",
  value: "1",
} as const;

export const WS_NEGOTIATE_QUERY = {
  clientBuild: "x-synara-client-build",
  protocolEpoch: "x-synara-protocol-epoch",
  minRevision: "x-synara-protocol-min-revision",
  maxRevision: "x-synara-protocol-max-revision",
  requiredCapability: "x-synara-required-capability",
} as const;

export const MAX_WEBSOCKET_MESSAGE_BYTES = 2 * 1024 * 1024;
export const WS_SIDECHAT_SOURCE_TRANSCRIPT_CAPABILITY = "orchestration.sidechat-source-transcript";
export const WS_GITHUB_PROJECT_PROVISIONING_CAPABILITY = "projects.github-provisioning";
export const WS_FILESYSTEM_CREATE_FOLDER_CAPABILITY = "filesystem.create-folder";
export const WS_PROJECT_FILE_WATCH_CAPABILITY = "projects.file-watch";
export const WS_TURN_DISPATCH_SETTLEMENT_CAPABILITY = "orchestration.turn-dispatch-settlement";
export const WS_USAGE_LIMIT_RECOVERY_CAPABILITY = "orchestration.usage-limit-recovery";
export const WS_THREAD_GOAL_VISIBLE_START_CAPABILITY = "orchestration.thread-goal-visible-start";
export const WS_SERVER_RUNTIME_STATUS_CAPABILITY = "server.runtime-status";
export const WS_CANVAS_LIBRARY_CAPABILITY = "canvas.library";
export const WS_PROJECT_IMPORT_LOOKUP_CAPABILITY = "orchestration.project-import-lookup";
export const WS_GIT_ACTION_RECOVERY_CAPABILITY = "git.action-recovery";
// Project summaries, Hub actions and paged Library search are available.
export const WS_HUB_WORKSPACE_CAPABILITY = "projectAgent.hubs-v1";
// The host knows the `mates.*` methods. A host built before SynMate answers an unknown method with a
// connection-wide RPC defect, so clients only send `mates.*` to hosts that advertise this.
export const WS_MATES_CAPABILITY = "mates.synmate";
// The host knows the `inbox.recaps.*` methods (Inbox chat recaps). Clients only send them to
// hosts that advertise this, for the same reason as SynMate's.
export const WS_INBOX_CHAT_RECAPS_CAPABILITY = "inbox.chat-recaps";
/** Paired devices may read and resolve connector proposals and relay OAuth redirects. */
export const WS_MCP_CONNECTOR_PAIRED_APPROVAL_CAPABILITY = "mcp-connectors.paired-approval";
/** Shell subscriptions accept `afterSequence` + `batchReplay` for cursor-resumed catch-up. */
export const WS_SHELL_RESUME_CAPABILITY = "orchestration.shell-resume";
/** Thread subscriptions accept `progressiveSnapshot` to stream a fast tail preview ahead of full history. */
export const WS_THREAD_PROGRESSIVE_SNAPSHOT_CAPABILITY =
  "orchestration.thread-progressive-snapshot";
/** Shell and thread subscriptions accept `compact: true` for lossless compact wire encoding and sparse deltas. */
export const WS_COMPACT_WIRE_CAPABILITY = "orchestration.compact-wire-v1";

// Capabilities the current client refuses to run without. Kept separate from
// the advertised server list so a newer client can still negotiate with an
// older server (over the legacy bootstrap socket) during a rollout window.
export const WS_CLIENT_REQUIRED_CAPABILITIES = [
  "orchestration.cursor-safe-streams",
  "orchestration.thread-detail-snapshot",
  "rpc.typed-errors",
  // git.createDetachedWorktree is a streaming RPC on this client; an older
  // server would answer it unary and the worktree-setup card would never
  // advance, so require the capability and fail negotiation with a clear
  // "update-server" instead.
  "git.worktree-setup-progress",
] as const;

export const WS_SERVER_CAPABILITIES = [
  REMOTE_AGENT_GATEWAY_CAPABILITY,
  REMOTE_THREAD_HANDOFF_CAPABILITY,
  ...WS_CLIENT_REQUIRED_CAPABILITIES,
  // Optional feature capability: older servers may omit it without making the
  // rest of a newer client unusable during a staggered rollout.
  WS_SIDECHAT_SOURCE_TRANSCRIPT_CAPABILITY,
  WS_GITHUB_PROJECT_PROVISIONING_CAPABILITY,
  WS_FILESYSTEM_CREATE_FOLDER_CAPABILITY,
  WS_PROJECT_FILE_WATCH_CAPABILITY,
  WS_TURN_DISPATCH_SETTLEMENT_CAPABILITY,
  WS_THREAD_GOAL_VISIBLE_START_CAPABILITY,
  WS_USAGE_LIMIT_RECOVERY_CAPABILITY,
  WS_GIT_ACTION_RECOVERY_CAPABILITY,
  WS_PROJECT_IMPORT_LOOKUP_CAPABILITY,
  WS_SERVER_RUNTIME_STATUS_CAPABILITY,
  WS_HUB_WORKSPACE_CAPABILITY,
  WS_MATES_CAPABILITY,
  WS_INBOX_CHAT_RECAPS_CAPABILITY,
  WS_CANVAS_LIBRARY_CAPABILITY,
  WS_MCP_CONNECTOR_PAIRED_APPROVAL_CAPABILITY,
  WS_SHELL_RESUME_CAPABILITY,
  WS_THREAD_PROGRESSIVE_SNAPSHOT_CAPABILITY,
  WS_COMPACT_WIRE_CAPABILITY,
  // Single-handshake connect: negotiation is available over plain HTTP at
  // WS_NEGOTIATE_HTTP_PATH, so a connect costs exactly one WebSocket upgrade.
  "transport.http-negotiate",
] as const;

export const WsCompatibilityAction = Schema.Literals(["reload", "update-client", "update-server"]);
export type WsCompatibilityAction = typeof WsCompatibilityAction.Type;

export const WsBootstrapNegotiateInput = Schema.Struct({
  protocolEpoch: Schema.Int,
  minRevision: NonNegativeInt,
  maxRevision: NonNegativeInt,
  clientBuild: Schema.String,
  requiredCapabilities: Schema.Array(Schema.String),
});
export type WsBootstrapNegotiateInput = typeof WsBootstrapNegotiateInput.Type;

export const WsBootstrapNegotiateResult = Schema.Struct({
  /** Controller reservation for a single remote renderer stream; never a credential. */
  remoteAttachmentId: Schema.optional(Schema.String),
  protocolEpoch: Schema.Int,
  negotiatedRevision: NonNegativeInt,
  serverBuild: Schema.String,
  serverInstanceId: Schema.String,
  capabilities: Schema.Array(Schema.String),
});
export type WsBootstrapNegotiateResult = typeof WsBootstrapNegotiateResult.Type;

export class WsCompatibilityError extends Schema.TaggedErrorClass<WsCompatibilityError>()(
  "WsCompatibilityError",
  {
    message: Schema.String,
    code: Schema.Literals([
      "WS_PROTOCOL_INCOMPATIBLE",
      "WS_CAPABILITIES_INCOMPATIBLE",
      "WS_NEGOTIATION_REQUIRED",
      "WS_SERVER_GENERATION_CHANGED",
    ]),
    retryable: Schema.Literal(false),
    action: WsCompatibilityAction,
    serverBuild: Schema.String,
    protocolEpoch: Schema.Int,
    minRevision: NonNegativeInt,
    maxRevision: NonNegativeInt,
  },
) {}
