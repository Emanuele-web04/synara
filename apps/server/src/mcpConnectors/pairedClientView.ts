// Paired devices never see a URL path, query or credentials (some servers keep an API key there) or stdio command details.

import type {
  McpConnector,
  McpConnectorPairedProposal,
  McpConnectorProposal,
} from "@synara/contracts";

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
    if (connector.transport === "stdio") return [];
    const origin = urlOrigin(connector.url);
    return origin === null ? [] : [{ ...connector, url: origin }];
  });
}

export function proposalConnectorForPairedClient(connector: McpConnector): McpConnector {
  if (connector.transport === "stdio") {
    const { cwd: _cwd, ...identity } = connector;
    return { ...identity, command: PAIRED_CLIENT_HIDDEN_VALUE, args: [], envKeys: [] };
  }
  return { ...connector, url: urlOrigin(connector.url) ?? PAIRED_CLIENT_HIDDEN_VALUE };
}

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
