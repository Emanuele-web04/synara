// FILE: pairedClientView.ts
// Purpose: What a paired device may read about this computer's connectors: enough to
//          mention or approve one (name, MCP server name, status, site for its logo),
//          never a URL path, query or credentials, since some servers keep an API key
//          there, and never a stdio process command, arguments, folder or env keys.
// Layer: Connectors
// Exports: connectorsForPairedClient, proposalConnectorForPairedClient,
//          proposalForPairedClient, PAIRED_CLIENT_HIDDEN_VALUE

import type {
  McpConnector,
  McpConnectorPairedProposal,
  McpConnectorProposal,
} from "@synara/contracts";

/**
 * Stands in for a required field a paired device must not see, so a record that
 * has to keep its schema shape (a resolved proposal) still reveals nothing.
 */
export const PAIRED_CLIENT_HIDDEN_VALUE = "hidden";

function urlOrigin(url: string): string | null {
  try {
    const origin = new URL(url).origin;
    return origin === "null" ? null : origin;
  } catch {
    return null;
  }
}

export function connectorsForPairedClient(
  connectors: readonly McpConnector[],
): readonly McpConnector[] {
  return connectors.flatMap((connector) => {
    // Process paths, arguments and environment keys stay on the owning computer.
    if (connector.transport === "stdio") return [];
    const origin = urlOrigin(connector.url);
    return origin === null ? [] : [{ ...connector, url: origin }];
  });
}

/**
 * The connector inside a resolved proposal, which a paired device must receive in
 * full schema shape. HTTP keeps only its origin. Stdio keeps its identity and
 * status while its command becomes {@link PAIRED_CLIENT_HIDDEN_VALUE}, with no
 * arguments, folder or environment keys. A URL without an origin is hidden the same way.
 */
export function proposalConnectorForPairedClient(connector: McpConnector): McpConnector {
  if (connector.transport === "stdio") {
    const { cwd: _cwd, ...identity } = connector;
    return { ...identity, command: PAIRED_CLIENT_HIDDEN_VALUE, args: [], envKeys: [] };
  }
  return { ...connector, url: urlOrigin(connector.url) ?? PAIRED_CLIENT_HIDDEN_VALUE };
}

/** The approval card a paired device shows; adding a stdio connector stays on this computer. */
export function proposalForPairedClient(
  proposal: McpConnectorProposal,
): McpConnectorPairedProposal {
  const { connector } = proposal;
  // Older hosts omit transport for remote HTTP connectors.
  const transport = connector.transport ?? "remote-http";
  return {
    proposalId: proposal.proposalId,
    threadId: proposal.threadId,
    action: proposal.action,
    state: proposal.state,
    name: connector.name,
    presetId: connector.presetId,
    transport,
    origin: connector.transport === "stdio" ? null : urlOrigin(connector.url),
    authKind: connector.authKind,
    pairedApprovable: !(proposal.action === "add" && transport === "stdio"),
  };
}
