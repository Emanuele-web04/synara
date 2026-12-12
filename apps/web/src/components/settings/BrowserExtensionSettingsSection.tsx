import type { DesktopBridge, DesktopBrowserExtensionSettings } from "@synara/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { useTranslation } from "~/i18n";
import { DebouncedSettingTextInput } from "./DebouncedSettingTextInput";
import { SettingsListRow, SettingsRow, SettingsSection } from "./SettingsPanelPrimitives";

const BROWSER_EXTENSION_STATUS_KEY = ["desktop", "browserExtensionStatus"] as const;

function siteList(value: string): string[] {
  return value
    .split(/[\s,]+/u)
    .map((host) => host.trim())
    .filter((host) => host.length > 0);
}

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
  const updateSettings = useMutation({
    mutationFn: (patch: Partial<DesktopBrowserExtensionSettings>) => bridge.updateSettings(patch),
    onSuccess: (settings) => {
      queryClient.setQueryData(BROWSER_EXTENSION_STATUS_KEY, (current) =>
        current ? { ...current, settings } : current,
      );
    },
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
        : updateSettings.isError
          ? t("settings:browserExtensionSettingsFailed")
          : null;
  const settings = status.data?.settings;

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
      {settings ? (
        <>
          <SettingsRow
            id="setting-browser-extension-blocked-sites"
            title="settings:browserExtensionBlockedSites"
            description="settings:browserExtensionBlockedSitesDescription"
            control={
              <DebouncedSettingTextInput
                className="w-full sm:w-64"
                value={settings.blockedHosts.join(", ")}
                placeholder={t("settings:browserExtensionSitesPlaceholder")}
                aria-label={t("settings:browserExtensionBlockedSites")}
                onCommit={(value) => updateSettings.mutate({ blockedHosts: siteList(value) })}
              />
            }
          />
          <SettingsRow
            id="setting-browser-extension-allowed-sites"
            title="settings:browserExtensionAllowedSites"
            description="settings:browserExtensionAllowedSitesDescription"
            control={
              <DebouncedSettingTextInput
                className="w-full sm:w-64"
                value={settings.allowedHosts.join(", ")}
                placeholder={t("settings:browserExtensionSitesPlaceholder")}
                aria-label={t("settings:browserExtensionAllowedSites")}
                onCommit={(value) => updateSettings.mutate({ allowedHosts: siteList(value) })}
              />
            }
          />
          <SettingsRow
            id="setting-browser-extension-idle-cleanup"
            title="settings:browserExtensionIdleCleanup"
            description="settings:browserExtensionIdleCleanupDescription"
            control={
              <div className="flex w-full items-center justify-end gap-2 sm:w-auto">
                <Input
                  type="number"
                  size="sm"
                  min={0}
                  max={1_440}
                  step={5}
                  inputMode="numeric"
                  variant="soft"
                  className="w-full text-right sm:w-20"
                  value={String(settings.idleMinutes)}
                  disabled={updateSettings.isPending}
                  onChange={(event) => {
                    const nextValue = event.target.value.trim();
                    if (nextValue.length === 0) return;
                    updateSettings.mutate({ idleMinutes: Number(nextValue) });
                  }}
                  aria-label={t("settings:browserExtensionIdleMinutesLabel")}
                />
                <span className="text-ui leading-snug text-muted-foreground">
                  {t("settings:browserExtensionIdleMinutesUnit")}
                </span>
              </div>
            }
          />
        </>
      ) : null}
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
