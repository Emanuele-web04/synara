import { useId, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "~/i18n";
import { activateHost } from "~/lib/hosts/activeHost";
import { readHostsApi } from "~/lib/hosts/api";
import { invalidateHostConnections, invalidateRemoteHosts } from "~/lib/hosts/queries";
import { callRemoteAccess, remoteAccessErrorMessage } from "~/lib/hosts/remoteAccess";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { SettingsListRow } from "./SettingsPanelPrimitives";

export function ConnectionsSshHost() {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);

  return (
    <>
      <SettingsListRow
        title={t("settings:sshAddHost")}
        description={t("settings:sshAddHostDescription")}
        actions={
          <Button size="xs" shape="capsule" onClick={() => setOpen(true)}>
            {t("settings:sshAddHost")}
          </Button>
        }
      />
      {open ? <SshHostDialog onClose={() => setOpen(false)} /> : null}
    </>
  );
}

function SshHostDialog({ onClose }: { readonly onClose: () => void }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const aliasId = useId();
  const aliases = useQuery({
    queryKey: ["local-ssh-aliases"],
    queryFn: async () => {
      const result = await callRemoteAccess({ operation: "list-ssh-aliases" });
      return result.kind === "ssh-aliases" ? result.aliases : [];
    },
    retry: false,
    gcTime: 0,
  });
  const [alias, setAlias] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const fallback = t("settings:sshSetupFailed");
  const connect = async () => {
    if (busy || !alias.trim()) return;
    setBusy(true);
    setError(undefined);
    try {
      const hosts = readHostsApi();
      if (!hosts) throw new Error(fallback);
      const paired = await callRemoteAccess({ operation: "add-ssh-host", alias: alias.trim() });
      if (paired.kind !== "paired") throw new Error(fallback);
      await Promise.all([
        invalidateHostConnections(queryClient),
        invalidateRemoteHosts(queryClient),
      ]);
      const connection = await hosts.connect({ hostId: paired.hostId });
      await activateHost({
        hostId: connection.hostId,
        hostName: connection.hostName,
        wsPath: connection.wsPath,
        ...(connection.executionScope ? { executionScope: connection.executionScope } : {}),
      });
      await invalidateHostConnections(queryClient);
      onClose();
    } catch (cause) {
      setError(remoteAccessErrorMessage(cause, fallback));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <DialogPopup className="max-w-md" showCloseButton={!busy}>
        <DialogHeader>
          <DialogTitle>{t("settings:sshAddHost")}</DialogTitle>
          <DialogDescription>{t("settings:sshSetupDescription")}</DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <form
            id={`${aliasId}-form`}
            className="space-y-2"
            onSubmit={(event) => {
              event.preventDefault();
              void connect();
            }}
          >
            <label htmlFor={aliasId} className="text-ui-sm">
              {t("settings:sshHostAlias")}
            </label>
            <Input
              id={aliasId}
              value={alias}
              onChange={(event) => setAlias(event.target.value)}
              disabled={busy}
              autoComplete="off"
              spellCheck={false}
              list={`${aliasId}-options`}
              required
              maxLength={128}
              pattern="[a-zA-Z0-9][a-zA-Z0-9_.\-]{0,127}"
            />
            <datalist id={`${aliasId}-options`}>
              {aliases.data?.map((value) => (
                <option key={value} value={value} />
              ))}
            </datalist>
            {error ? (
              <p role="alert" className="text-ui-sm text-destructive">
                {error}
              </p>
            ) : null}
            {busy ? (
              <p role="status" className="text-ui-sm text-muted-foreground">
                {t("settings:sshSetupBusy")}
              </p>
            ) : null}
          </form>
        </DialogPanel>
        <DialogFooter>
          <Button type="submit" form={`${aliasId}-form`} disabled={busy || !alias.trim()}>
            {t("settings:sshSetUpAndConnect")}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
