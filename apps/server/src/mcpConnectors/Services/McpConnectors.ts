import type {
  McpConnector,
  McpConnectorConnectInput,
  McpConnectorConnectResult,
  McpConnectorSetup,
  McpConnectorProposal,
  McpConnectorResolveProposalInput,
  McpConnectorResolveProposalResult,
} from "@synara/contracts";
import { Data, ServiceMap } from "effect";
import type { Effect } from "effect";

import type { McpConnectorProxyResult } from "../proxy.ts";
import type {
  McpConnectorApprovalOptions,
  McpConnectorCallbackOutcome,
  McpConnectorForwardRequest,
} from "../runtime.ts";

export class McpConnectorError extends Data.TaggedError("McpConnectorError")<{
  readonly message: string;
  readonly code?: string;
  readonly cause?: unknown;
}> {}

export interface McpConnectorsShape {
  readonly enabled: boolean;
  readonly list: () => Effect.Effect<ReadonlyArray<McpConnector>, McpConnectorError>;
  readonly connect: (
    input: McpConnectorConnectInput,
    options?: McpConnectorApprovalOptions,
  ) => Effect.Effect<McpConnectorConnectResult, McpConnectorError>;
  readonly reconnect: (
    connectorId: string,
    options?: McpConnectorApprovalOptions,
  ) => Effect.Effect<McpConnectorConnectResult, McpConnectorError>;
  readonly disconnect: (connectorId: string) => Effect.Effect<boolean, McpConnectorError>;
  readonly listProposals: () => Effect.Effect<
    ReadonlyArray<McpConnectorProposal>,
    McpConnectorError
  >;
  readonly proposeAdd: (
    input: unknown,
    threadId: string,
    cwd?: string,
    source?: string,
  ) => Effect.Effect<McpConnectorProposal, McpConnectorError>;
  readonly proposePresetOnce: (
    presetId: string,
    threadId: string,
  ) => Effect.Effect<
    { readonly proposal: McpConnectorProposal; readonly created: boolean } | null,
    McpConnectorError
  >;
  readonly proposeRemove: (
    connectorId: string,
    threadId: string,
  ) => Effect.Effect<McpConnectorProposal, McpConnectorError>;
  readonly resolveProposal: (
    input: McpConnectorResolveProposalInput,
    options?: McpConnectorApprovalOptions,
  ) => Effect.Effect<McpConnectorResolveProposalResult, McpConnectorError>;
  readonly setup: () => Effect.Effect<McpConnectorSetup, McpConnectorError>;
  readonly completeAuthorization: (query: {
    readonly state: string | undefined;
    readonly code: string | undefined;
    readonly error: string | undefined;
    readonly errorDescription: string | undefined;
  }) => Effect.Effect<McpConnectorCallbackOutcome>;
  readonly forward: (
    connectorId: string,
    request: McpConnectorForwardRequest,
  ) => Effect.Effect<McpConnectorProxyResult>;
}

export class McpConnectors extends ServiceMap.Service<McpConnectors, McpConnectorsShape>()(
  "synara/mcpConnectors/Services/McpConnectors",
) {}
