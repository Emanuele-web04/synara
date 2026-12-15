import { queryOptions } from "@tanstack/react-query";

import { ensureNativeApi } from "~/nativeApi";

export const MCP_CONNECTORS_QUERY_KEY = ["server", "mcpConnectors"] as const;

export function mcpConnectorsQueryOptions() {
  return queryOptions({
    queryKey: MCP_CONNECTORS_QUERY_KEY,
    queryFn: () => ensureNativeApi().server.listMcpConnectors(),
    staleTime: 5_000,
    retry: false,
  });
}
