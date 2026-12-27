import { Schema } from "effect";

import { IsoDateTime, TrimmedNonEmptyString } from "./baseSchemas";

export const McpConnectorId = TrimmedNonEmptyString;
export type McpConnectorId = typeof McpConnectorId.Type;

export const McpConnectorAuthKind = Schema.Literals(["oauth", "none"]);
export type McpConnectorAuthKind = typeof McpConnectorAuthKind.Type;

export const McpConnectorStatus = Schema.Literals(["connected", "unreachable", "needs-auth"]);
export type McpConnectorStatus = typeof McpConnectorStatus.Type;

const McpConnectorFields = {
  connectorId: McpConnectorId,
  presetId: Schema.NullOr(TrimmedNonEmptyString),
  name: TrimmedNonEmptyString,
  serverName: TrimmedNonEmptyString,
  authKind: McpConnectorAuthKind,
  usesOwnOAuthApp: Schema.optional(Schema.Boolean),
  usesApiKey: Schema.optional(Schema.Boolean),
  status: McpConnectorStatus,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
};

const StdioFields = {
  command: TrimmedNonEmptyString.check(Schema.isMaxLength(4096)),
  args: Schema.Array(Schema.String.check(Schema.isMaxLength(8192))).check(Schema.isMaxLength(128)),
  cwd: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(4096))),
};

/** Private connection configuration. Environment values belong only in the secret store. */
export const McpConnectorTransport = Schema.Union([
  Schema.Struct({ transport: Schema.Literal("remote-http"), url: TrimmedNonEmptyString }),
  Schema.Struct({ transport: Schema.Literal("local-http"), url: TrimmedNonEmptyString }),
  Schema.Struct({
    transport: Schema.Literal("stdio"),
    ...StdioFields,
    env: Schema.optional(Schema.Record(Schema.String, Schema.String)),
  }),
]);
export type McpConnectorTransport = typeof McpConnectorTransport.Type;

export const McpConnector = Schema.Union([
  Schema.Struct({
    ...McpConnectorFields,
    // Older hosts omit transport for remote HTTP connectors.
    transport: Schema.optional(Schema.Literals(["remote-http", "local-http"])),
    url: TrimmedNonEmptyString,
  }),
  Schema.Struct({
    ...McpConnectorFields,
    transport: Schema.Literal("stdio"),
    ...StdioFields,
    envKeys: Schema.Array(Schema.String),
  }),
]);
export type McpConnector = typeof McpConnector.Type;

const HttpConnectFields = {
  name: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(60))),
  clientId: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(256))),
  clientSecret: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(512))),
};
export const McpConnectorConnectInput = Schema.Union([
  Schema.Struct({
    ...HttpConnectFields,
    presetId: TrimmedNonEmptyString.check(Schema.isMaxLength(64)),
    /** For presets with an optional account. Omitted keeps the saved access; false switches to anonymous. */
    signIn: Schema.optional(Schema.Boolean),
    apiKey: Schema.optional(
      TrimmedNonEmptyString.check(Schema.isMaxLength(512), Schema.isPattern(/^[\x21-\x7e]+$/u)),
    ),
  }).annotate({ parseOptions: { onExcessProperty: "error" } }),
  Schema.Struct({
    ...HttpConnectFields,
    url: TrimmedNonEmptyString.check(Schema.isMaxLength(2048)),
  }).annotate({ parseOptions: { onExcessProperty: "error" } }),
  Schema.Struct({
    name: TrimmedNonEmptyString.check(Schema.isMaxLength(60)),
    ...StdioFields,
    env: Schema.optional(
      Schema.Record(
        Schema.String.check(Schema.isPattern(/^[A-Za-z_][A-Za-z0-9_]*$/u)),
        Schema.String.check(Schema.isMaxLength(32768)),
      ),
    ),
  }).annotate({ parseOptions: { onExcessProperty: "error" } }),
]);
export type McpConnectorConnectInput = typeof McpConnectorConnectInput.Type;

export const McpConnectorReconnectInput = Schema.Struct({
  connectorId: McpConnectorId,
}).annotate({ parseOptions: { onExcessProperty: "error" } });
export type McpConnectorReconnectInput = typeof McpConnectorReconnectInput.Type;

/** A paired device reconnects by id, since it sees each connector's URL cut to its origin. */
export const McpConnectorConnectRequest = Schema.Union([
  McpConnectorConnectInput,
  McpConnectorReconnectInput,
]);
export type McpConnectorConnectRequest = typeof McpConnectorConnectRequest.Type;

export const MCP_CONNECTOR_CLIENT_REQUIRED_ERROR_CODE = "mcp-connector-client-required";

export const McpConnectorSetup = Schema.Struct({
  redirectUrl: TrimmedNonEmptyString,
});
export type McpConnectorSetup = typeof McpConnectorSetup.Type;

export const McpConnectorConnectResult = Schema.Struct({
  authorizationUrl: Schema.NullOr(TrimmedNonEmptyString),
  connector: Schema.NullOr(McpConnector),
});
export type McpConnectorConnectResult = typeof McpConnectorConnectResult.Type;

export const McpConnectorDisconnectInput = Schema.Struct({
  connectorId: McpConnectorId,
});
export type McpConnectorDisconnectInput = typeof McpConnectorDisconnectInput.Type;

export const McpConnectorDisconnectResult = Schema.Struct({
  disconnected: Schema.Boolean,
});
export type McpConnectorDisconnectResult = typeof McpConnectorDisconnectResult.Type;

export const McpConnectorProposal = Schema.Struct({
  proposalId: TrimmedNonEmptyString,
  threadId: TrimmedNonEmptyString,
  action: Schema.Literals(["add", "remove"]),
  state: Schema.Literals(["pending", "accepted", "dismissed"]),
  connector: McpConnector,
  source: Schema.optional(Schema.String),
});
export type McpConnectorProposal = typeof McpConnectorProposal.Type;

export const McpConnectorResolveProposalInput = Schema.Struct({
  proposalId: TrimmedNonEmptyString,
  resolution: Schema.Literals(["accepted", "dismissed"]),
});
export type McpConnectorResolveProposalInput = typeof McpConnectorResolveProposalInput.Type;

export const McpConnectorResolveProposalResult = Schema.Struct({
  proposal: McpConnectorProposal,
  authorizationUrl: Schema.NullOr(TrimmedNonEmptyString),
});
export type McpConnectorResolveProposalResult = typeof McpConnectorResolveProposalResult.Type;

export const MCP_CONNECTOR_OWNER_APPROVAL_REQUIRED_ERROR_CODE =
  "mcp-connector-owner-approval-required";

/** Paired devices see only enough for an approval card: never URL path, query, command, arguments, env keys or source. */
export const McpConnectorPairedProposal = Schema.Struct({
  proposalId: TrimmedNonEmptyString,
  threadId: TrimmedNonEmptyString,
  action: Schema.Literals(["add", "remove"]),
  state: Schema.Literals(["pending", "accepted", "dismissed"]),
  name: TrimmedNonEmptyString,
  presetId: Schema.NullOr(TrimmedNonEmptyString),
  transport: Schema.Literals(["remote-http", "local-http", "stdio"]),
  origin: Schema.NullOr(TrimmedNonEmptyString),
  authKind: McpConnectorAuthKind,
  pairedApprovable: Schema.Boolean,
});
export type McpConnectorPairedProposal = typeof McpConnectorPairedProposal.Type;

export const McpConnectorGetProposalInput = Schema.Struct({
  proposalId: TrimmedNonEmptyString,
});
export type McpConnectorGetProposalInput = typeof McpConnectorGetProposalInput.Type;

export const McpConnectorCompleteAuthorizationInput = Schema.Struct({
  state: Schema.String.check(Schema.isNonEmpty(), Schema.isMaxLength(512)),
  code: Schema.optional(Schema.String.check(Schema.isMaxLength(4096))),
  error: Schema.optional(Schema.String.check(Schema.isMaxLength(256))),
  errorDescription: Schema.optional(Schema.String.check(Schema.isMaxLength(2048))),
});
export type McpConnectorCompleteAuthorizationInput =
  typeof McpConnectorCompleteAuthorizationInput.Type;

export const McpConnectorCompleteAuthorizationResult = Schema.Union([
  Schema.Struct({ ok: Schema.Literal(true), name: Schema.String }),
  Schema.Struct({ ok: Schema.Literal(false), title: Schema.String, message: Schema.String }),
]);
export type McpConnectorCompleteAuthorizationResult =
  typeof McpConnectorCompleteAuthorizationResult.Type;
