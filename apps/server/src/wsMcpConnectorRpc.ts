// FILE: wsMcpConnectorRpc.ts
// Purpose: The Connectors RPC handlers and who may call each one.
// Layer: server RPC handlers
//
// Connector sign-in redirects to this server's gateway origin. The owner finishes
// it in a browser on this computer, so owner management needs a loopback-only
// instance. A paired device may read the list and a single proposal (cut to what
// an approval card needs), resolve a proposal, and relay the OAuth redirect it
// caught on its own loopback, which works whenever the redirect URL is loopback,
// whatever the bind; the single-use `state` minted at sign-in stays the only
// authority for that relay, exactly as for the browser callback. Accepting a
// stdio connector runs a command here, so only the owner approves it; anyone
// may dismiss one, since dismissing grants nothing.

import {
  type McpConnectorCompleteAuthorizationInput,
  type McpConnectorGetProposalInput,
  type McpConnectorResolveProposalInput,
  type McpConnectorConnectInput,
  type McpConnectorDisconnectInput,
  MCP_CONNECTOR_OWNER_APPROVAL_REQUIRED_ERROR_CODE,
  WS_METHODS,
  WsRpcError,
} from "@synara/contracts";
import { Effect } from "effect";

import type { McpConnectorError, McpConnectorsShape } from "./mcpConnectors/Services/McpConnectors";
import {
  connectorsForPairedClient,
  proposalConnectorForPairedClient,
  proposalForPairedClient,
} from "./mcpConnectors/pairedClientView";
import { isLoopbackHost } from "./startupAccess";
import { CurrentWsSessionRole } from "./wsConnectionSessions";
import { requireWsOwnerSession } from "./wsOwnerAuthorization";
import { isOwnerRole } from "./wsOwnerOnly";

export interface McpConnectorRpcHandlerDeps {
  readonly connectors: McpConnectorsShape;
  /** Bound to a loopback host with no public URL: sign-in can return here. */
  readonly loopbackOnly: boolean;
  readonly toRpcError: (cause: unknown, fallbackMessage: string) => WsRpcError;
}

const MANAGE_ON_HOST_MESSAGE = "Connectors can be managed only on the computer running Synara.";
const OWNER_APPROVAL_REQUIRED_MESSAGE =
  "Approve this connector on the computer running Synara: it runs a command there.";
const REDIRECT_NOT_LOOPBACK_MESSAGE =
  "Connector sign-in on this server returns to a network address, not loopback. Approve it on the computer running Synara.";

/** A phone can catch only a redirect to loopback: 127.0.0.1, ::1 or localhost. */
function isLoopbackRedirectUrl(redirectUrl: string): boolean {
  try {
    const { hostname } = new URL(redirectUrl);
    return hostname !== "" && isLoopbackHost(hostname);
  } catch {
    return false;
  }
}

const fromConnectorError = (error: McpConnectorError) =>
  new WsRpcError({ message: error.message, ...(error.code ? { code: error.code } : {}) });

export function makeMcpConnectorRpcHandlers({
  connectors,
  loopbackOnly,
  toRpcError,
}: McpConnectorRpcHandlerDeps) {
  const requireEnabled = Effect.suspend(() =>
    connectors.enabled
      ? Effect.void
      : Effect.fail(
          new WsRpcError({
            message: "Connectors are unavailable on this server.",
            code: "mcp-connectors-unavailable",
            retryable: false,
          }),
        ),
  );
  const requireLoopbackOnly = loopbackOnly
    ? Effect.void
    : Effect.fail(new WsRpcError({ message: MANAGE_ON_HOST_MESSAGE }));
  const requireLoopbackRedirect = Effect.suspend(() => connectors.setup()).pipe(
    Effect.mapError(fromConnectorError),
    Effect.flatMap(({ redirectUrl }) =>
      isLoopbackRedirectUrl(redirectUrl)
        ? Effect.void
        : Effect.fail(new WsRpcError({ message: REDIRECT_NOT_LOOPBACK_MESSAGE })),
    ),
  );
  const isOwnerSession = Effect.gen(function* () {
    return isOwnerRole(yield* CurrentWsSessionRole);
  });

  /** Gates run before the connector effect is built, so a refusal does no work. */
  const run = <A>(
    gate: Effect.Effect<void, WsRpcError>,
    make: () => Effect.Effect<A, McpConnectorError | WsRpcError>,
    fallbackMessage: string,
  ) =>
    requireEnabled.pipe(
      Effect.andThen(gate),
      Effect.andThen(
        Effect.suspend(make).pipe(
          Effect.mapError((error) =>
            error._tag === "McpConnectorError" ? fromConnectorError(error) : error,
          ),
        ),
      ),
      Effect.mapError((cause) => toRpcError(cause, fallbackMessage)),
    );
  const ownerOnHost = requireWsOwnerSession.pipe(Effect.andThen(requireLoopbackOnly));

  const resolveForPairedClient = (input: McpConnectorResolveProposalInput) =>
    Effect.gen(function* () {
      const proposal = (yield* connectors.listProposals()).find(
        (entry) => entry.proposalId === input.proposalId,
      );
      if (
        input.resolution === "accepted" &&
        proposal?.action === "add" &&
        proposal.connector.transport === "stdio"
      ) {
        return yield* Effect.fail(
          new WsRpcError({
            message: OWNER_APPROVAL_REQUIRED_MESSAGE,
            code: MCP_CONNECTOR_OWNER_APPROVAL_REQUIRED_ERROR_CODE,
            retryable: false,
          }),
        );
      }
      const result = yield* connectors.resolveProposal(input, { pairedDevice: true });
      // The runtime has already checked that the sign-in link is safe to open off-host.
      return {
        proposal: {
          proposalId: result.proposal.proposalId,
          threadId: result.proposal.threadId,
          action: result.proposal.action,
          state: result.proposal.state,
          connector: proposalConnectorForPairedClient(result.proposal.connector),
        },
        authorizationUrl: result.authorizationUrl,
      };
    });

  return {
    [WS_METHODS.serverListMcpConnectors]: () =>
      run(
        Effect.void,
        () =>
          Effect.gen(function* () {
            const owner = loopbackOnly && (yield* isOwnerSession);
            const list = yield* connectors.list();
            return owner ? list : connectorsForPairedClient(list);
          }),
        "Failed to list connectors",
      ),
    [WS_METHODS.serverListMcpConnectorProposals]: () =>
      run(ownerOnHost, () => connectors.listProposals(), "Failed to list connector proposals"),
    // Any session gets the same slim card: it is what the phone renders.
    [WS_METHODS.serverGetMcpConnectorProposal]: (input: McpConnectorGetProposalInput) =>
      run(
        Effect.void,
        () =>
          connectors.listProposals().pipe(
            Effect.map((proposals) => {
              const proposal = proposals.find((entry) => entry.proposalId === input.proposalId);
              return proposal ? proposalForPairedClient(proposal) : null;
            }),
          ),
        "Failed to read connector proposal",
      ),
    [WS_METHODS.serverResolveMcpConnectorProposal]: (input: McpConnectorResolveProposalInput) =>
      Effect.flatMap(isOwnerSession, (owner) =>
        owner
          ? run(
              requireLoopbackOnly,
              () => connectors.resolveProposal(input),
              "Failed to resolve connector proposal",
            )
          : run(
              requireLoopbackRedirect,
              () => resolveForPairedClient(input),
              "Failed to resolve connector proposal",
            ),
      ),
    [WS_METHODS.serverCompleteMcpConnectorAuthorization]: (
      input: McpConnectorCompleteAuthorizationInput,
    ) =>
      Effect.flatMap(isOwnerSession, (owner) =>
        run(
          owner ? requireLoopbackOnly : requireLoopbackRedirect,
          () =>
            connectors.completeAuthorization({
              state: input.state,
              code: input.code,
              error: input.error,
              errorDescription: input.errorDescription,
            }),
          "Failed to complete connector sign-in",
        ),
      ),
    [WS_METHODS.serverConnectMcpConnector]: (input: McpConnectorConnectInput) =>
      run(ownerOnHost, () => connectors.connect(input), "Failed to connect"),
    [WS_METHODS.serverGetMcpConnectorSetup]: () =>
      run(ownerOnHost, () => connectors.setup(), "Failed to read connector setup"),
    [WS_METHODS.serverDisconnectMcpConnector]: (input: McpConnectorDisconnectInput) =>
      run(
        ownerOnHost,
        () =>
          connectors
            .disconnect(input.connectorId)
            .pipe(Effect.map((disconnected) => ({ disconnected }))),
        "Failed to disconnect",
      ),
  };
}
