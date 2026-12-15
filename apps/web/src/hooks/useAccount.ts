import type {
  AccountDeleteInput,
  AccountAuthenticateOtpInput,
  AccountBeginSsoInput,
  AccountMe,
  AccountSendOtpInput,
  AccountStatus,
  AccountUpdateProfileInput,
  AccountUploadAvatarInput,
} from "@synara/contracts";
import { useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useCallback } from "react";
import { readProfileThemeAccent } from "./useTheme";
import { resolveAccountAvailability } from "~/lib/accountLogic";
import {
  accountQueryKeys,
  accountStatusQueryOptions,
  cancelAccountStatusFetches,
  invalidateAccountStatus,
  removeAccountScopedQueries,
} from "~/lib/accountReactQuery";
import { ensureNativeApi } from "~/nativeApi";
import { isBetaFeatureOn } from "~/betaFeatures";
import { readExecutionContext } from "~/lib/hosts/executionContext";

export const ACCOUNT_STATUS_WRITE_KEY = ["account", "status-write"] as const;

const mutationGenerations = new WeakMap<QueryClient, number>();
type StatusWriteFence = { generation: number; statusRevision: number };

function openAccountVerificationUrl(url: string) {
  const api = ensureNativeApi();
  return api.account.openVerificationUrl({ url });
}

export function useAccount() {
  const queryClient = useQueryClient();
  const statusQuery = useQuery(accountStatusQueryOptions());

  const setStatus = (status: AccountStatus) => {
    queryClient.setQueryData<AccountStatus>(accountQueryKeys.status(), (previous) => {
      if (
        status.state === "signed-in" &&
        previous?.state === "signed-in" &&
        status.me.id === previous.me.id &&
        status.me.organization.id === previous.me.organization.id &&
        !status.accountAuthority &&
        previous.accountAuthority
      ) {
        return { ...status, accountAuthority: previous.accountAuthority };
      }
      return status;
    });
  };

  /** Cancel the in-flight status fetch before the RPC and invalidate after, so a stale pre-mutation answer cannot overwrite newer state. */
  const statusFence = {
    mutationKey: ACCOUNT_STATUS_WRITE_KEY,
    onMutate: async (): Promise<StatusWriteFence> => {
      const generation = (mutationGenerations.get(queryClient) ?? 0) + 1;
      mutationGenerations.set(queryClient, generation);
      await cancelAccountStatusFetches(queryClient);
      return {
        generation,
        statusRevision: queryClient.getQueryState(accountQueryKeys.status())?.dataUpdateCount ?? 0,
      };
    },
    onSettled: () => invalidateAccountStatus(queryClient),
  };

  const mayWriteStatus = (fence: StatusWriteFence | undefined) =>
    fence !== undefined &&
    mutationGenerations.get(queryClient) === fence.generation &&
    (queryClient.getQueryState(accountQueryKeys.status())?.dataUpdateCount ?? 0) ===
      fence.statusRevision;

  const sendOtp = useMutation({
    mutationFn: async (input: AccountSendOtpInput) => {
      const api = ensureNativeApi();
      return api.account.sendOtp(input);
    },
  });

  // The input carries the emailed code, a credential like a password: pass it through and keep it nowhere.
  const authenticateOtp = useMutation({
    ...statusFence,
    mutationFn: async (input: AccountAuthenticateOtpInput) => {
      const api = ensureNativeApi();
      return api.account.authenticateOtp(input);
    },
    onSuccess: (status: AccountStatus, _input, fence) => {
      if (!mayWriteStatus(fence)) return;
      // Drop account-scoped caches of any previous identity: the usage-summary key has no user id, so a stale entry shows the last user's usage.
      removeAccountScopedQueries(queryClient);
      setStatus(status);
    },
  });

  const beginSso = useMutation({
    mutationFn: async (input: AccountBeginSsoInput) => {
      const api = ensureNativeApi();
      return api.account.beginSso(input);
    },
  });

  // No RPC timeout: the server waits on the loopback callback; if the socket drops, credentials persist server-side and refetch recovers.
  const completeSso = useMutation({
    ...statusFence,
    mutationFn: async (input: { ssoId: string; signal?: AbortSignal }) => {
      const api = ensureNativeApi();
      return api.account.completeSso(
        { ssoId: input.ssoId },
        input.signal ? { signal: input.signal } : undefined,
      );
    },
    onSuccess: (status: AccountStatus, _input, fence) => {
      if (!mayWriteStatus(fence)) return;
      removeAccountScopedQueries(queryClient);
      setStatus(status);
    },
  });

  // Keep this stable: the sign-in dialog keys an effect on it whose cleanup cancels the live SSO attempt.
  const cancelSso = useCallback((ssoId: string) => {
    const api = ensureNativeApi();
    return api.account.cancelSso({ ssoId });
  }, []);

  const updateProfile = useMutation({
    ...statusFence,
    // A manual save following background accent sync must be the last writer.
    scope: { id: "account-profile" },
    mutationFn: async (input: AccountUpdateProfileInput) => {
      const api = ensureNativeApi();
      return api.account.updateProfile({ ...input, themeAccent: readProfileThemeAccent() });
    },
    onSuccess: (me: AccountMe, _input, fence) => {
      if (!mayWriteStatus(fence)) return;
      setStatus({ state: "signed-in", me });
    },
  });

  const uploadAvatar = useMutation({
    ...statusFence,
    mutationFn: async (input: AccountUploadAvatarInput) => {
      const api = ensureNativeApi();
      return api.account.uploadAvatar(input);
    },
    onSuccess: (me: AccountMe, _input, fence) => {
      if (!mayWriteStatus(fence)) return;
      setStatus({ state: "signed-in", me });
    },
  });

  const deleteAvatar = useMutation({
    ...statusFence,
    mutationFn: async () => {
      const api = ensureNativeApi();
      return api.account.deleteAvatar();
    },
    onSuccess: (me: AccountMe, _input, fence) => {
      if (!mayWriteStatus(fence)) return;
      setStatus({ state: "signed-in", me });
    },
  });

  const signOut = useMutation({
    ...statusFence,
    mutationFn: async () => {
      const api = ensureNativeApi();
      await api.account.signOut();
    },
    onSuccess: (_result, _input, fence) => {
      if (!mayWriteStatus(fence)) return;
      setStatus({ state: "signed-out" });
      removeAccountScopedQueries(queryClient);
    },
  });

  const deleteAccount = useMutation({
    ...statusFence,
    mutationFn: (input: AccountDeleteInput) => ensureNativeApi().account.deleteAccount(input),
    onSuccess: (_result, _input, fence) => {
      if (!mayWriteStatus(fence)) return;
      setStatus({ state: "signed-out" });
      removeAccountScopedQueries(queryClient);
    },
  });

  const status = statusQuery.data ?? null;
  /** me is null when signed out and when the read is unanswered; keep them apart so a failed read does not show sign-in over a live session. */
  const availability = resolveAccountAvailability({
    status,
    pending: statusQuery.isPending,
    error: statusQuery.isError,
  });

  return {
    status,
    statusPending: availability.statusPending,
    statusUnavailable: availability.statusUnavailable,
    signedOut: availability.signedOut,
    refetchStatus: statusQuery.refetch,
    profileSyncEnabled:
      isBetaFeatureOn("accountProfileSync") &&
      readExecutionContext()?.controller.capabilities.accountProfileSync === true,
    me: availability.me,
    statusQuery,
    sendOtp,
    authenticateOtp,
    beginSso,
    completeSso,
    cancelSso,
    updateProfile,
    uploadAvatar,
    deleteAvatar,
    signOut,
    deleteAccount,
    openVerificationUrl: openAccountVerificationUrl,
  } as const;
}
