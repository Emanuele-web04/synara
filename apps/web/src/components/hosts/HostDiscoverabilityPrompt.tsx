import { useCallback, useState } from "react";

import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { Button } from "~/components/ui/button";
import { toastManager } from "~/components/ui/toast";
import { useAccount } from "~/hooks/useAccount";
import { useHosts } from "~/hooks/useHosts";
import { accountErrorMessage } from "~/lib/accountLogic";
import { shouldPromptForDiscoverability } from "~/lib/hosts/enrollment";
import { t } from "~/i18n";

export function HostDiscoverabilityPrompt() {
  const account = useAccount();
  const remote = useHosts({ enabled: account.me !== null });
  const [dismissed, setDismissed] = useState(false);

  const decision = shouldPromptForDiscoverability(remote.enrollment);
  const host = remote.enrollment?.host ?? null;
  const organizationName = account.me?.organization.name ?? "your workspace";

  const answer = useCallback(
    async (discoverable: boolean) => {
      if (!host) return;
      try {
        await remote.setDiscoverable.mutateAsync({ hostId: host.id, discoverable });
        setDismissed(true);
        toastManager.add({
          type: "success",
          title: discoverable ? "Machine shared" : "Machine kept private",
          description: discoverable
            ? `${host.name} is now available to everyone in ${organizationName}.`
            : `${host.name} stays visible only to you.`,
        });
      } catch (cause) {
        toastManager.add({
          type: "error",
          title: "Could not save that choice",
          description: accountErrorMessage(cause, "Try again in a moment."),
        });
      }
    },
    [host, organizationName, remote.setDiscoverable],
  );

  const open = decision.prompt && !dismissed && host !== null;
  if (!host) return null;

  const pending = remote.setDiscoverable.isPending;

  return (
    <Dialog open={open}>
      <DialogPopup showCloseButton={false} className="sm:max-w-[420px]">
        <DialogHeader>
          <DialogTitle>
            {t("workspace:shareThisMachineWith", { organization: organizationName })}
          </DialogTitle>
          <DialogDescription>
            {t("workspace:shareThisMachineDescription", {
              organization: organizationName,
              host: host.name,
            })}
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" disabled={pending} onClick={() => void answer(false)}>
            {t("workspace:keepPrivate")}
          </Button>
          <Button disabled={pending} onClick={() => void answer(true)}>
            {pending ? t("workspace:saving") : t("workspace:share")}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
