import type { ProviderKind } from "@synara/contracts";
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import type { AppSettings, ProviderInstanceOption } from "~/appSettings";
import { refreshProviderInstanceModels } from "~/hooks/useProviderModelCatalog";
import { useTranslation } from "~/i18n";
import { RefreshCwIcon } from "~/lib/icons";
import { settleAfter } from "~/lib/settle";

import { Button } from "../../ui/button";
import { toastManager } from "../../ui/toast";

export function RefreshProviderModelsButton(props: {
  provider: ProviderKind;
  accounts: ReadonlyArray<ProviderInstanceOption>;
  settings: AppSettings;
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [pending, setPending] = useState(false);
  const enabledAccounts = props.accounts.filter((account) => account.enabled);

  const refreshAll = async () => {
    setPending(true);
    await settleAfter(
      async () => {
        const results = await Promise.allSettled(
          enabledAccounts.map((account) =>
            refreshProviderInstanceModels({
              queryClient,
              settings: props.settings,
              provider: props.provider,
              instanceId: account.instanceId,
              cwd: null,
              refresh: "now",
            }),
          ),
        );
        const failed = enabledAccounts.filter((_, index) => results[index]?.status === "rejected");
        if (failed.length === 0) {
          toastManager.add({
            type: "success",
            title: t("settings:modelsUpdated"),
            description: t("settings:modelsUpdatedForAccounts", {
              count: enabledAccounts.length,
            }),
          });
          return;
        }
        toastManager.add({
          type: "error",
          title: t("settings:couldntUpdateModels"),
          description: failed.map((account) => account.label).join(", "),
        });
      },
      () => setPending(false),
    );
  };

  return (
    <Button
      type="button"
      size="xs"
      variant="ghost"
      onClick={() => void refreshAll()}
      disabled={pending || enabledAccounts.length === 0}
      title={t("settings:refreshModelsForEveryAccount")}
    >
      <RefreshCwIcon
        aria-hidden="true"
        className={pending ? "size-3.5 motion-safe:animate-spin" : "size-3.5"}
      />
      {t("settings:refreshModels")}
    </Button>
  );
}
