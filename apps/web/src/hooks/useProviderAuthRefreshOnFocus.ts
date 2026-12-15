import { useProviderStatusRefresh } from "./useProviderStatusRefresh";

// Minimum gap so rapid focus/visibility changes cannot spawn redundant CLI probes on the server.
export const PROVIDER_AUTH_REFRESH_MIN_INTERVAL_MS = 15_000;

export function useProviderAuthRefreshOnFocus(options?: { readonly enabled?: boolean }): void {
  useProviderStatusRefresh({
    ...(options?.enabled !== undefined ? { enabled: options.enabled } : {}),
    minIntervalMs: PROVIDER_AUTH_REFRESH_MIN_INTERVAL_MS,
    refreshOnFocus: true,
  });
}
