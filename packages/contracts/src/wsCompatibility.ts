import { REMOTE_AGENT_GATEWAY_CAPABILITY } from "./remoteAgentGateway";
import { REMOTE_THREAD_HANDOFF_CAPABILITY } from "./remoteThreadHandoff";
import { Schema } from "effect";

import { NonNegativeInt } from "./baseSchemas";

export const WS_PROTOCOL_EPOCH = 1;
// Revision 3 replaced pullRequests.list with githubInbox.list; a revision-2 client would call methods this server no longer serves.
export const WS_PROTOCOL_MIN_REVISION = 3;
export const WS_PROTOCOL_MAX_REVISION = 3;
export const WS_BOOTSTRAP_METHOD = "bootstrap.negotiate";
export const WS_BOOTSTRAP_PATH = "/ws/bootstrap";
export const WS_NEGOTIATE_HTTP_PATH = "/ws/negotiate";
export const WS_FEATURE_PATH = "/ws";

export const WS_STREAM_LIMITS = {
  totalPerClient: 28,
  threadPerClient: 8,
} as const;

export const WS_COMPATIBILITY_QUERY = {
  clientBuild: "x-synara-client-build",
  protocolEpoch: "x-synara-protocol-epoch",
  protocolRevision: "x-synara-protocol-revision",
  serverInstanceId: "x-synara-server-instance",
} as const;

/** Compressing multi-megabyte snapshots over loopback only adds latency, so a co-located client opts out of permessage-deflate. */
export const WS_FEATURE_UNCOMPRESSED_QUERY = {
  name: "x-synara-uncompressed",
  value: "1",
} as const;

/** A stream Request header: how many unacknowledged chunks its client can take in order. Without it, one. */
export const WS_STREAM_WINDOW_HEADER = "x-synara-stream-window";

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
export const WS_CANVAS_LIBRARY_ITEMS_CAPABILITY = "canvas.library-items";
export const WS_PROJECT_IMPORT_LOOKUP_CAPABILITY = "orchestration.project-import-lookup";
export const WS_GIT_ACTION_RECOVERY_CAPABILITY = "git.action-recovery";
export const WS_WORKTREE_SETUP_SCRIPT_CAPABILITY = "git.worktree-setup-script";
export const WS_HUB_WORKSPACE_CAPABILITY = "projectAgent.hubs-v1";
// A host built before SynMate answers an unknown method with a connection-wide RPC defect, so only send `mates.*` to hosts advertising this.
export const WS_MATES_CAPABILITY = "mates.synmate";
export const WS_SWARMS_CAPABILITY = "swarms.v1";
export const WS_INBOX_CHAT_RECAPS_CAPABILITY = "inbox.chat-recaps";
export const WS_MCP_CONNECTOR_PAIRED_APPROVAL_CAPABILITY = "mcp-connectors.paired-approval";
// A host without storage usage answers the unknown method with a connection-wide RPC defect, so the client checks this first.
export const WS_STORAGE_USAGE_CAPABILITY = "server.storage-usage";
export const WS_SHELL_RESUME_CAPABILITY = "orchestration.shell-resume";
export const WS_THREAD_PROGRESSIVE_SNAPSHOT_CAPABILITY =
  "orchestration.thread-progressive-snapshot";
export const WS_COMPACT_WIRE_CAPABILITY = "orchestration.compact-wire-v1";

// Kept apart from the advertised server list so a newer client can still negotiate with an older server during rollout.
export const WS_CLIENT_REQUIRED_CAPABILITIES = [
  "orchestration.cursor-safe-streams",
  "orchestration.thread-detail-snapshot",
  "rpc.typed-errors",
  // git.createDetachedWorktree streams here; an older server answers unary and the setup card never advances, so require the capability.
  "git.worktree-setup-progress",
] as const;

export const WS_SERVER_CAPABILITIES = [
  REMOTE_AGENT_GATEWAY_CAPABILITY,
  REMOTE_THREAD_HANDOFF_CAPABILITY,
  ...WS_CLIENT_REQUIRED_CAPABILITIES,
  WS_SIDECHAT_SOURCE_TRANSCRIPT_CAPABILITY,
  WS_GITHUB_PROJECT_PROVISIONING_CAPABILITY,
  WS_FILESYSTEM_CREATE_FOLDER_CAPABILITY,
  WS_PROJECT_FILE_WATCH_CAPABILITY,
  WS_TURN_DISPATCH_SETTLEMENT_CAPABILITY,
  WS_THREAD_GOAL_VISIBLE_START_CAPABILITY,
  WS_USAGE_LIMIT_RECOVERY_CAPABILITY,
  WS_GIT_ACTION_RECOVERY_CAPABILITY,
  WS_WORKTREE_SETUP_SCRIPT_CAPABILITY,
  WS_PROJECT_IMPORT_LOOKUP_CAPABILITY,
  WS_SERVER_RUNTIME_STATUS_CAPABILITY,
  WS_HUB_WORKSPACE_CAPABILITY,
  WS_MATES_CAPABILITY,
  WS_SWARMS_CAPABILITY,
  WS_INBOX_CHAT_RECAPS_CAPABILITY,
  WS_CANVAS_LIBRARY_CAPABILITY,
  WS_CANVAS_LIBRARY_ITEMS_CAPABILITY,
  WS_MCP_CONNECTOR_PAIRED_APPROVAL_CAPABILITY,
  WS_STORAGE_USAGE_CAPABILITY,
  WS_SHELL_RESUME_CAPABILITY,
  WS_THREAD_PROGRESSIVE_SNAPSHOT_CAPABILITY,
  WS_COMPACT_WIRE_CAPABILITY,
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
