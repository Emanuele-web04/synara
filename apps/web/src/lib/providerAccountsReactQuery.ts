import type { ThreadId } from "@synara/contracts";
import { queryOptions } from "@tanstack/react-query";

import { readNativeApi } from "~/nativeApi";

export const providerAccountsQueryKeys = {
  all: ["provider-accounts"] as const,
  snapshot: ["provider-accounts", "snapshot"] as const,
  threadBinding: (threadId: ThreadId) => ["provider-accounts", "thread-binding", threadId] as const,
};

export function providerAccountsSnapshotQueryOptions(enabled: boolean) {
  return queryOptions({
    queryKey: providerAccountsQueryKeys.snapshot,
    queryFn: async () => (await readNativeApi()?.providerAccounts?.getSnapshot()) ?? null,
    enabled,
    // Older servers and paired sessions may not expose these owner-only methods.
    retry: false,
    gcTime: 0,
  });
}

export function providerAccountThreadBindingQueryOptions(threadId: ThreadId, enabled: boolean) {
  return queryOptions({
    queryKey: providerAccountsQueryKeys.threadBinding(threadId),
    queryFn: async () =>
      (await readNativeApi()?.providerAccounts?.getThreadBinding({ threadId })) ?? null,
    enabled,
    retry: false,
    gcTime: 0,
  });
}
