import type { SavedInboxRecap, StatsGetRecapResult } from "@synara/contracts";
import { useInfiniteQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { useAccount } from "~/hooks/useAccount";
import { ensureNativeApi } from "~/nativeApi";
import { readExecutionContext } from "~/lib/hosts/executionContext";
import { readHostsApi } from "~/lib/hosts/api";
import { useAccountDialogStore } from "~/components/account/accountDialogStore";
import { Button } from "~/components/ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "~/components/ui/collapsible";
import { getFormatLocale, t } from "~/i18n";

type HistoryProps = {
  recap: StatsGetRecapResult | undefined;
  renderRecap: (saved: SavedInboxRecap) => ReactNode;
};

export function InboxRecapHistory(props: HistoryProps) {
  const account = useAccount();
  const status = account.status;
  const openSignIn = useAccountDialogStore((store) => store.openSignIn);
  if (status?.state !== "signed-in") {
    if (!account.signedOut) {
      return (
        <div className="flex items-center justify-between gap-3 text-ui-sm text-muted-foreground">
          <span>
            {account.statusUnavailable
              ? t("workspace:yourAccountIsUnavailableSavedRecapsResumeWhen")
              : t("workspace:checkingYourAccount")}
          </span>
        </div>
      );
    }
    return (
      <div className="flex items-center justify-between gap-3 text-ui-sm text-muted-foreground">
        <span>{t("workspace:signInToAutomaticallySavePrivateRecapsAcross")}</span>
        <Button variant="outline" size="sm" onClick={openSignIn}>
          {t("workspace:signIn")}
        </Button>
      </div>
    );
  }
  const scope = JSON.stringify([status.accountAuthority, status.me.id, status.me.organization.id]);
  return (
    <PrivateRecapHistory
      key={scope}
      {...props}
      scope={scope}
      expectedUserId={status.me.id}
      expectedOrganizationId={status.me.organization.id}
    />
  );
}

function PrivateRecapHistory({
  recap,
  renderRecap,
  scope,
  expectedUserId,
  expectedOrganizationId,
}: HistoryProps & { scope: string; expectedUserId: string; expectedOrganizationId: string }) {
  const queryClient = useQueryClient();
  // Remote frames run in the controller's timezone, so their recap window cannot be saved under the source host's identity.
  const executionContext = readExecutionContext();
  const isRemoteExecution = Boolean(executionContext?.remoteHostId || executionContext?.remote);
  const recapSaveDescription = isRemoteExecution
    ? "Remote recaps sync privately from their source computer when signed in. To save one immediately, open the Inbox on that computer. Saved history remains available here."
    : "Your signed-in computer automatically saves recaps, including project names, to your private account. Save privately updates this day now. Saved history stays available when this computer is offline.";
  const [open, setOpen] = useState(false);
  const queryKey = ["account", "inboxRecaps", scope] as const;
  const history = useInfiniteQuery({
    queryKey,
    enabled: open,
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) =>
      ensureNativeApi().account.listInboxRecaps({
        limit: 20,
        ...(pageParam ? { cursor: pageParam } : {}),
      }),
    getNextPageParam: (page) => page.nextCursor,
    staleTime: 30_000,
    retry: 1,
  });
  const save = useMutation({
    mutationFn: async () => {
      if (!recap) throw new Error("Load a recap before saving it.");
      if (isRemoteExecution) throw new Error("Save recaps on their source computer.");
      const api = ensureNativeApi();
      const hostsApi = readHostsApi();
      const sourceHostId = hostsApi ? (await hostsApi.enrollment()).host?.id : undefined;
      if (!sourceHostId)
        throw new Error("Link this computer to your account before saving a recap.");
      const start = new Date(recap.totals.from);
      const day = `${start.getFullYear()}-${String(start.getMonth() + 1).padStart(2, "0")}-${String(start.getDate()).padStart(2, "0")}`;
      return api.account.saveInboxRecap({
        expectedUserId,
        expectedOrganizationId,
        request: {
          sourceHostId,
          day,
          timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
          recap,
        },
      });
    },
    onSuccess: () => {
      setOpen(true);
      void queryClient.invalidateQueries({ queryKey });
    },
  });
  const remove = useMutation({
    mutationFn: (id: string) => ensureNativeApi().account.deleteInboxRecap({ id }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey }),
  });
  const recaps = history.data?.pages.flatMap((page) => page.recaps) ?? [];
  const seenIds = new Set<string>();
  const uniqueRecaps = recaps.filter((item) => {
    if (seenIds.has(item.id)) return false;
    seenIds.add(item.id);
    return true;
  });
  return (
    <Collapsible open={open} onOpenChange={setOpen} className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <CollapsibleTrigger className="text-ui font-medium">
          {t("workspace:savedRecaps")} {open ? "−" : "+"}
        </CollapsibleTrigger>
        <Button
          variant="outline"
          size="sm"
          disabled={!recap || save.isPending || isRemoteExecution}
          onClick={() => save.mutate()}
        >
          {save.isPending ? t("workspace:saving2") : t("workspace:savePrivately")}
        </Button>
      </div>
      <p className="text-ui-sm text-muted-foreground">{recapSaveDescription}</p>
      {save.isSuccess ? (
        <p role="status" className="text-ui-sm text-status-success">
          {t("workspace:recapSavedToYourAccount")}
        </p>
      ) : null}
      {save.isError || remove.isError ? (
        <p role="alert" className="text-ui-sm text-destructive">
          {save.error?.message ??
            remove.error?.message ??
            t("workspace:theSavedRecapCouldNotBeUpdated")}
        </p>
      ) : null}
      <CollapsiblePanel className="flex flex-col gap-3">
        {history.isPending ? (
          <p className="text-ui-sm text-muted-foreground">{t("workspace:loadingSavedRecaps")}</p>
        ) : null}
        {history.isError ? (
          <div className="flex items-center justify-between gap-3 text-ui-sm">
            <span>{t("workspace:savedRecapsCouldNotBeLoaded")}</span>
            <Button variant="outline" size="xs" onClick={() => void history.refetch()}>
              {t("workspace:tryAgain")}
            </Button>
          </div>
        ) : null}
        {history.isSuccess && uniqueRecaps.length === 0 ? (
          <p className="text-ui-sm text-muted-foreground">{t("workspace:noSavedRecapsYet")}</p>
        ) : null}
        {uniqueRecaps.map((saved) => (
          <Collapsible key={saved.id} className="rounded-2xl border border-border p-4">
            <div className="flex items-center justify-between gap-3">
              <CollapsibleTrigger className="min-w-0 text-left text-ui">
                {saved.day} · {saved.sourceHostName}
                <span className="block text-ui-xs text-muted-foreground">
                  {t("workspace:recapSavedAt", {
                    timezone: saved.timezone,
                    date: new Date(saved.savedAt).toLocaleString(getFormatLocale()),
                  })}
                </span>
              </CollapsibleTrigger>
              <Button
                variant="ghost"
                size="xs"
                disabled={remove.isPending}
                onClick={() => remove.mutate(saved.id)}
              >
                {t("workspace:delete2")}
              </Button>
            </div>
            <CollapsiblePanel className="pt-4">{renderRecap(saved)}</CollapsiblePanel>
          </Collapsible>
        ))}
        {history.hasNextPage ? (
          <Button
            variant="outline"
            size="sm"
            disabled={history.isFetchingNextPage}
            onClick={() => void history.fetchNextPage()}
          >
            {history.isFetchingNextPage ? t("workspace:loading") : t("workspace:loadOlderRecaps")}
          </Button>
        ) : null}
      </CollapsiblePanel>
    </Collapsible>
  );
}
