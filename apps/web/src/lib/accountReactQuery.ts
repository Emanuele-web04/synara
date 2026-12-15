import { readWorkspaceSessions, reconcileWorkspaceAccount } from "./hosts/workspaceSessions";
import {
  controlAccountScope,
  accountStatusScope,
  adoptControlAccountScope,
} from "./hosts/controlQueryScope";
import { remoteHostQueryKeys } from "./hosts/queries";
import { readExecutionContext } from "./hosts/executionContext";
import { deactivateHost } from "./hosts/activeHost";

import type { AccountStatus, UsageSummary } from "@synara/contracts";
import { hashKey, queryOptions, type QueryClient } from "@tanstack/react-query";
import { ensureNativeApi } from "~/nativeApi";
import { runAccountBillingOperation } from "./accountBilling";

export const accountQueryKeys = {
  all: ["account"] as const,
  status: () => ["account", "status"] as const,
  billing: (scope: string) => ["account", "billing", scope, controlAccountScope()] as const,
  usageSummaryAll: () => ["account", "usageSummary"] as const,
  /** Keyed by user id so one identity's cached usage never renders for another when another renderer switches accounts. */
  usageSummary: (userId: string, utcOffsetMinutes: number) =>
    ["account", "usageSummary", userId, utcOffsetMinutes, controlAccountScope()] as const,
};

export function accountBillingQueryOptions(status: AccountStatus | null) {
  const scope = accountStatusScope(status ?? { state: "signed-out" });
  return queryOptions({
    queryKey: accountQueryKeys.billing(scope),
    enabled: status?.state === "signed-in",
    queryFn: ({ signal }) =>
      runAccountBillingOperation(scope, (account) => account.billingStatus(), signal),
    staleTime: 0,
    refetchOnWindowFocus: true,
    refetchOnReconnect: true,
    retry: false,
  });
}

/** Re-read often while a remote workspace is open so an account change elsewhere closes its frames promptly, even in an unfocused window. */
export const ACCOUNT_STATUS_REMOTE_WORKSPACE_INTERVAL_MS = 60_000;

/** Each read is a /me call (plus a token refresh after the 5-minute token expires); focus, reconnect and mutations already re-read it. */
export const ACCOUNT_STATUS_INTERVAL_MS = 10 * 60_000;

function accountStatusRefetchInterval(): number {
  return readExecutionContext()?.remote || readWorkspaceSessions().length > 0
    ? ACCOUNT_STATUS_REMOTE_WORKSPACE_INTERVAL_MS
    : ACCOUNT_STATUS_INTERVAL_MS;
}

/** Six retries (1s to 32s) cover wake and launch outages a single retry missed; an unreachable account still settles as unavailable. */
export const ACCOUNT_STATUS_RETRY_LIMIT = 6;

export function accountStatusRetryDelayMs(attemptIndex: number): number {
  return Math.min(1_000 * 2 ** Math.max(0, attemptIndex), 32_000);
}

/** An unanswered read is not signed-out: useAccount reports it as unknown so the local-mode sign-in entry does not show over a valid session. */
export function accountStatusQueryOptions() {
  return queryOptions({
    queryKey: accountQueryKeys.status(),
    queryFn: async (): Promise<AccountStatus> => {
      const api = ensureNativeApi();
      return api.account.status();
    },
    staleTime: 60_000,
    refetchOnWindowFocus: true,
    refetchOnReconnect: true,
    refetchInterval: accountStatusRefetchInterval,
    retry: ACCOUNT_STATUS_RETRY_LIMIT,
    retryDelay: accountStatusRetryDelayMs,
  });
}

/** The client passes its own fixed UTC offset so the service buckets days and hours to the caller's local day. */
export function accountUsageSummaryQueryOptions(input: {
  userId: string | null;
  enabled?: boolean;
}) {
  const utcOffsetMinutes = -new Date().getTimezoneOffset();
  return queryOptions({
    queryKey: accountQueryKeys.usageSummary(input.userId ?? "", utcOffsetMinutes),
    enabled: input.userId !== null && (input.enabled ?? true),
    staleTime: 60_000,
    refetchOnWindowFocus: false,
    retry: 1,
    queryFn: async (): Promise<UsageSummary> => {
      const api = ensureNativeApi();
      return api.account.usageSummary({ utcOffsetMinutes });
    },
  });
}

/** A completeSso cut off by a dropped socket still persisted credentials server-side; re-reading the session after any change recovers that. */
export async function invalidateAccountStatus(queryClient: QueryClient): Promise<void> {
  await queryClient.invalidateQueries({ queryKey: accountQueryKeys.status() });
}

/** Removal, not invalidation: invalidation keeps stale data (private skill names) renderable; while signed out nothing refetches. */
export function removeAccountScopedQueries(queryClient: QueryClient): void {
  const filter = {
    predicate: (query: { queryKey: readonly unknown[] }) =>
      (query.queryKey[0] === "account" && query.queryKey[1] !== "status") ||
      query.queryKey[0] === remoteHostQueryKeys.all[0],
  };
  void queryClient.cancelQueries(filter);
  queryClient.removeQueries(filter);
}

/** An account switch can arrive via a plain status refetch (another renderer signs out A, in B) that mutation paths do not evict. */
export function watchAccountIdentityChanges(queryClient: QueryClient): () => void {
  const statusHash = hashKey(accountQueryKeys.status());
  const initialStatus = queryClient.getQueryData<AccountStatus>(accountQueryKeys.status()) ?? {
    state: "signed-out" as const,
  };
  adoptControlAccountScope(initialStatus);
  let knownScope = accountStatusScope(initialStatus);
  return queryClient.getQueryCache().subscribe((event) => {
    if (
      event.type !== "updated" ||
      event.action.type !== "success" ||
      hashKey(event.query.queryKey) !== statusHash
    )
      return;
    const status = event.query.state.data as AccountStatus | undefined;
    if (!status) return;
    const nextScope = accountStatusScope(status);
    adoptControlAccountScope(status);
    reconcileWorkspaceAccount(status);
    if (nextScope === knownScope) return;
    knownScope = nextScope;
    removeAccountScopedQueries(queryClient);
    const remote = readExecutionContext()?.remote;
    if (
      remote &&
      (status.state !== "signed-in" ||
        status.me.id !== remote.userId ||
        status.me.organization.id !== remote.organizationId ||
        status.accountAuthority !== remote.accountAuthority)
    ) {
      try {
        deactivateHost();
      } catch {
        // Never leave the previous account's transcript visible to the new one if storage blocks draft recovery and the reload guard fails.
        const message = document.createElement("main");
        message.textContent =
          "Account changed. Editor recovery could not be saved because browser storage is unavailable. Restore storage access, then reload to return to this computer.";
        document.body.replaceChildren(message);
      }
    }
  });
}

/** Cancel the in-flight status fetch so its late result cannot overwrite the mutation's newer cache write; invalidate after settlement. */
export async function cancelAccountStatusFetches(queryClient: QueryClient): Promise<void> {
  await queryClient.cancelQueries({ queryKey: accountQueryKeys.status() });
}
