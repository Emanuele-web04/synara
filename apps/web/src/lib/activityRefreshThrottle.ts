import type { QueryClient } from "@tanstack/react-query";
import { Throttler } from "@tanstack/react-pacer";

export const ACTIVITY_REFRESH_MIN_INTERVAL_MS = 2_000;

export function createActivityRefreshThrottle(
  refresh: (queryClient: QueryClient, cwd: string) => void,
): (queryClient: QueryClient, cwds: Iterable<string>) => void {
  const throttlersByClient = new WeakMap<QueryClient, Map<string, Throttler<() => void>>>();
  return (queryClient, cwds) => {
    let throttlers = throttlersByClient.get(queryClient);
    if (!throttlers) {
      throttlers = new Map();
      throttlersByClient.set(queryClient, throttlers);
    }
    for (const cwd of new Set(cwds)) {
      if (cwd.length === 0) continue;
      let throttler = throttlers.get(cwd);
      if (!throttler) {
        throttler = new Throttler(() => refresh(queryClient, cwd), {
          wait: ACTIVITY_REFRESH_MIN_INTERVAL_MS,
          leading: true,
          trailing: true,
        });
        throttlers.set(cwd, throttler);
      }
      throttler.maybeExecute();
    }
  };
}
