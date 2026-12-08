import type {
  ProviderAccountsRebindThreadInput,
  ProviderAccountsSnapshot,
  ProviderAccountsThreadBinding,
  ThreadId,
} from "@synara/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";

import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "~/components/ui/alert-dialog";
import { Button } from "~/components/ui/button";
import { toastManager } from "~/components/ui/toast";
import { useTranslation } from "~/i18n";
import { controlAccountScope } from "~/lib/hosts/controlQueryScope";
import {
  providerAccountsQueryKeys,
  providerAccountsSnapshotQueryOptions,
  providerAccountThreadBindingQueryOptions,
} from "~/lib/providerAccountsReactQuery";
import { ensureNativeApi } from "~/nativeApi";
import {
  addWsTransportStateListener,
  getWsSettlingThreadIds,
  readLatestWsTransportState,
  subscribeWsTurnSettlements,
} from "~/wsTransportEvents";

import { EnvironmentLabeledSection } from "./EnvironmentRow";

function accountRenewal(
  threadId: ThreadId,
  binding: ProviderAccountsThreadBinding["binding"],
  snapshot: ProviderAccountsSnapshot | null | undefined,
) {
  if (!binding?.instanceId || !binding.boundInstanceId || binding.ordinal === 0) return null;
  const account = snapshot?.providers
    .find((entry) => entry.provider === binding.provider)
    ?.accounts.find(
      (entry) => entry.ordinal === binding.ordinal && entry.instanceId === binding.instanceId,
    );
  if (
    !account?.displayName ||
    account.agent?.state !== "connected" ||
    account.agent.generation <= binding.agentGeneration
  ) {
    return null;
  }
  const request: ProviderAccountsRebindThreadInput = {
    threadId,
    provider: binding.provider,
    ordinal: binding.ordinal,
    expectedGeneration: binding.agentGeneration,
    targetGeneration: account.agent.generation,
    expectedInstanceId: binding.boundInstanceId,
  };
  return { instanceId: binding.instanceId, label: account.displayName, request };
}

type RenewalConfirmation = NonNullable<ReturnType<typeof accountRenewal>> & {
  readonly scope: string;
  readonly transportEpoch: number;
};

export function EnvironmentAccountSection({
  threadId,
  enabled,
}: {
  readonly threadId: ThreadId;
  readonly enabled: boolean;
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const settlingThreadIds = useSyncExternalStore(
    subscribeWsTurnSettlements,
    getWsSettlingThreadIds,
    getWsSettlingThreadIds,
  );
  const available = enabled && !settlingThreadIds.has(threadId);
  const [confirmation, setConfirmation] = useState<RenewalConfirmation | null>(null);
  const canRenew = useRef(false);
  const transportEpoch = useRef(0);
  useLayoutEffect(() => {
    canRenew.current = available;
    if (!available) setConfirmation(null);
    return () => {
      canRenew.current = false;
    };
  }, [available]);
  useEffect(
    () =>
      addWsTransportStateListener((state) => {
        if (state === "open") return;
        transportEpoch.current++;
        setConfirmation(null);
      }),
    [],
  );

  const bindingQuery = useQuery(providerAccountThreadBindingQueryOptions(threadId, available));
  const snapshotQuery = useQuery(
    providerAccountsSnapshotQueryOptions(
      available && bindingQuery.isSuccess && !!bindingQuery.data?.binding,
    ),
  );
  const renewal = useMutation({
    mutationFn: async (offer: RenewalConfirmation) => {
      const renewalStillAllowed = () =>
        canRenew.current &&
        offer.transportEpoch === transportEpoch.current &&
        controlAccountScope() === offer.scope &&
        !getWsSettlingThreadIds().has(threadId);
      if (!renewalStillAllowed()) return;
      const api = ensureNativeApi().providerAccounts;
      const [binding, snapshot] = await Promise.all([
        api.getThreadBinding({ threadId }),
        api.getSnapshot(),
      ]);
      if (!renewalStillAllowed()) return;
      const current = accountRenewal(threadId, binding.binding, snapshot);
      if (
        !current ||
        current.instanceId !== offer.instanceId ||
        current.label !== offer.label ||
        current.request.provider !== offer.request.provider ||
        current.request.ordinal !== offer.request.ordinal ||
        current.request.expectedInstanceId !== offer.request.expectedInstanceId ||
        current.request.expectedGeneration !== offer.request.expectedGeneration ||
        current.request.targetGeneration !== offer.request.targetGeneration
      ) {
        throw new Error(t("The account changed. Refresh before renewing it."));
      }
      await api.rebindThread(offer.request);
    },
    onSettled: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: providerAccountsQueryKeys.snapshot }),
        queryClient.invalidateQueries({
          queryKey: providerAccountsQueryKeys.threadBinding(threadId),
        }),
      ]);
    },
    onError: (error) =>
      toastManager.add({
        type: "error",
        title: t("Could not use reconnected account"),
        description: error.message,
      }),
  });

  if (
    !available ||
    !bindingQuery.isSuccess ||
    bindingQuery.isFetching ||
    !snapshotQuery.isSuccess ||
    snapshotQuery.isFetching
  ) {
    return null;
  }
  const offer = accountRenewal(threadId, bindingQuery.data?.binding, snapshotQuery.data);
  if (!offer) return null;

  return (
    <EnvironmentLabeledSection label={t("Account")}>
      <span className="truncate px-2 text-ui-sm text-muted-foreground">{offer.label}</span>
      <Button
        type="button"
        size="xs"
        variant="outline"
        disabled={renewal.isPending}
        onClick={() => {
          const transport = readLatestWsTransportState();
          if (transport !== null && transport !== "open") return;
          setConfirmation({
            ...offer,
            scope: controlAccountScope(),
            transportEpoch: transportEpoch.current,
          });
        }}
      >
        {t("Use reconnected account")}
      </Button>
      <AlertDialog
        open={confirmation !== null}
        onOpenChange={(open) => !open && setConfirmation(null)}
      >
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("Use reconnected account?")}</AlertDialogTitle>
            <AlertDialogDescription>
              {t(
                "The reconnected login may belong to a different account. Synara will start a fresh provider session and may send this chat’s retained conversation history on the next turn.",
              )}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button type="button" variant="outline" size="sm" />}>
              {t("common:form_cancel")}
            </AlertDialogClose>
            <Button
              type="button"
              size="sm"
              onClick={() => {
                if (!confirmation) return;
                setConfirmation(null);
                renewal.mutate(confirmation);
              }}
            >
              {t("Use reconnected account")}
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </EnvironmentLabeledSection>
  );
}
