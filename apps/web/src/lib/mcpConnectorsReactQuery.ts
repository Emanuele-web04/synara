// FILE: mcpConnectorsReactQuery.ts
// Purpose: The one react-query definition of the Connectors list, shared by Settings and
//   the composer's `@` menu so a connect or disconnect refreshes both.
// Layer: Web data access
// Exports: MCP_CONNECTORS_QUERY_KEY, mcpConnectorsQueryOptions

import { useMemo } from "react";
import type { ProviderKind } from "@synara/contracts";
import { providerSupportsMcpConnectors } from "@synara/shared/mcpConnectors";
import { MCP_CONNECTORS_ON } from "../betaFeatures";
import { queryOptions, useQuery } from "@tanstack/react-query";

import { ensureNativeApi } from "~/nativeApi";

export const MCP_CONNECTORS_QUERY_KEY = ["server", "mcpConnectors"] as const;

export function mcpConnectorsQueryOptions() {
  return queryOptions({
    queryKey: MCP_CONNECTORS_QUERY_KEY,
    queryFn: () => ensureNativeApi().server.listMcpConnectors(),
    staleTime: 5_000,
    // A refusal (connectors off, or an old host) is definitive; retrying only
    // repeats it. Paired clients read the list with each URL cut to its origin.
    retry: false,
  });
}

export function useMentionableConnectors(selectedProvider: ProviderKind) {
  // Connectors are mentionable only where the session receives them.
  const connectorsMentionable =
    MCP_CONNECTORS_ON && providerSupportsMcpConnectors(selectedProvider);
  const connectorsQuery = useQuery({
    ...mcpConnectorsQueryOptions(),
    enabled: connectorsMentionable,
  });
  return useMemo(
    () =>
      connectorsMentionable
        ? (connectorsQuery.data ?? []).filter((connector) => connector.status === "connected")
        : [],
    [connectorsMentionable, connectorsQuery.data],
  );
}
