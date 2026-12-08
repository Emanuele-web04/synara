import type { DesktopBridge } from "@synara/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { Button } from "~/components/ui/button";
import { useTranslation } from "~/i18n";
import { SettingsListRow, SettingsRow, SettingsSection } from "./SettingsPanelPrimitives";

const BROWSER_EXTENSION_STATUS_KEY = ["desktop", "browserExtensionStatus"] as const;

export function BrowserExtensionSettingsSection() {
  const bridge = typeof window === "undefined" ? undefined : window.desktopBridge?.browserExtension;
  return bridge ? <PairedBrowserSettings bridge={bridge} /> : null;
}

function PairedBrowserSettings({
  bridge,
}: {
  bridge: NonNullable<DesktopBridge["browserExtension"]>;
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const status = useQuery({
    queryKey: BROWSER_EXTENSION_STATUS_KEY,
    queryFn: () => bridge.getStatus(),
    refetchInterval: 2_000,
  });
  const refreshStatus = () =>
    queryClient.invalidateQueries({ queryKey: BROWSER_EXTENSION_STATUS_KEY });
  const pair = useMutation({
    mutationFn: () => bridge.pair(),
    gcTime: 0,
    onSuccess: async () => {
      await queryClient.cancelQueries({ queryKey: BROWSER_EXTENSION_STATUS_KEY });
      queryClient.setQueryData(
        BROWSER_EXTENSION_STATUS_KEY,
        status.data ? { ...status.data, pairingPending: true } : undefined,
      );
      void refreshStatus();
    },
  });
  const revoke = useMutation({
    mutationFn: (profileId: string) => bridge.revoke(profileId),
    onSuccess: refreshStatus,
  });
  const { data: pairing, reset: resetPairing } = pair;
  const pairingPending = status.data?.pairingPending;
  useEffect(() => {
    if (!pairing) return;
    if (pairingPending === false) {
      resetPairing();
      return;
    }
    const expiry = window.setTimeout(
      resetPairing,
      Math.max(0, Date.parse(pairing.expiresAt) - Date.now()),
    );
    return () => window.clearTimeout(expiry);
  }, [pairing, pairingPending, resetPairing]);
  const error = pair.isError
    ? t("settings:browserExtensionPairFailed")
    : revoke.isError
      ? t("settings:browserExtensionRevokeFailed")
      : status.isError
        ? t("settings:browserExtensionStatusFailed")
        : null;

  return (
    <SettingsSection title="settings:browserExtensionTitle">
      <SettingsRow
        id="setting-browser-extension"
        title="settings:browserExtensionPair"
        description="settings:browserExtensionDescription"
        control={
          <Button
            size="sm"
            variant="outline"
            disabled={pair.isPending || revoke.isPending}
            onClick={() => {
              revoke.reset();
              pair.mutate();
            }}
          >
            {t("settings:browserExtensionPair")}
          </Button>
        }
      >
        {error ? (
          <p role="alert" className="mt-2 text-ui-sm text-destructive">
            {error}
          </p>
        ) : null}
        {pairing ? (
          <div role="status" className="mt-2 space-y-1">
            <code className="select-all font-mono text-ui font-semibold">{pairing.formatted}</code>
            <p className="text-ui-sm text-muted-foreground">
              {t("settings:browserExtensionPairingInstructions", { port: pairing.port })}
            </p>
          </div>
        ) : null}
      </SettingsRow>
      {status.data?.browsers.map((browser) => (
        <SettingsListRow
          key={browser.profileId}
          title={browser.name}
          description={
            browser.connected
              ? t("settings:browserExtensionConnected")
              : t("settings:browserExtensionDisconnected")
          }
          actions={
            <Button
              size="sm"
              variant="outline"
              aria-label={t("settings:browserExtensionRevokeNamed", { browser: browser.name })}
              disabled={revoke.isPending || pair.isPending}
              onClick={() => revoke.mutate(browser.profileId)}
            >
              {t("settings:browserExtensionRevoke")}
            </Button>
          }
        />
      ))}
    </SettingsSection>
  );
}
