import { PINNED_SITE_IDS, PINNED_SITES, type PinnedSiteId } from "@synara/shared/browserSession";
import { findMcpConnectorPreset } from "@synara/shared/mcpConnectors";
import { useQuery } from "@tanstack/react-query";

import { MCP_CONNECTORS_ON } from "~/betaFeatures";
import { pinnedSiteIcon } from "~/components/Icons";
import { Button } from "~/components/ui/button";
import { Switch } from "~/components/ui/switch";
import { useTranslation } from "~/i18n";
import { mcpConnectorsQueryOptions } from "~/lib/mcpConnectorsReactQuery";
import { connectorTarget, presetTarget, useMcpConnectorDialog } from "./McpConnectorConnectDialog";
import { SettingsListRow } from "./SettingsPanelPrimitives";

export function PinnedSiteSettings({
  ids,
  onChange,
}: {
  ids: readonly PinnedSiteId[];
  onChange: (ids: readonly PinnedSiteId[]) => void;
}) {
  const { t } = useTranslation();
  const { setTarget, dialog } = useMcpConnectorDialog();
  const connectors = useQuery({
    ...mcpConnectorsQueryOptions(),
    enabled: MCP_CONNECTORS_ON,
    staleTime: 0,
  });

  return (
    <>
      {connectors.isError ? (
        <SettingsListRow
          title={t("settings:connectorsLoadFailed")}
          actions={
            <Button variant="outline" onClick={() => void connectors.refetch()}>
              {t("settings:retry")}
            </Button>
          }
        />
      ) : null}
      {PINNED_SITE_IDS.map((id) => {
        const { name, connectorPresetId } = PINNED_SITES[id];
        const Icon = pinnedSiteIcon(id);
        const pinned = ids.includes(id);
        const preset =
          MCP_CONNECTORS_ON && connectorPresetId
            ? findMcpConnectorPreset(connectorPresetId)
            : undefined;
        const saved =
          preset &&
          connectors.data?.find((entry) => entry.transport !== "stdio" && entry.url === preset.url);
        const connected = !connectors.isError && saved?.status === "connected";
        const connect = () => {
          if (!preset || connected || connectors.isError) return;
          setTarget(
            saved && saved.transport !== "stdio" ? connectorTarget(saved) : presetTarget(preset),
          );
        };
        return (
          <SettingsListRow
            key={id}
            leading={<Icon className="size-5" aria-hidden="true" />}
            title={name}
            description={
              connected
                ? t("settings:pinnedSiteConnected")
                : pinned && !connectors.isPending && !connectors.isError
                  ? t("settings:pinnedSitePageOnly")
                  : null
            }
            actions={
              <>
                {pinned && preset && !connected && !connectors.isError ? (
                  <Button variant="outline" onClick={connect} disabled={connectors.isPending}>
                    {t("settings:pinnedSiteConnect")}
                  </Button>
                ) : null}
                <Switch
                  aria-label={t("settings:pinnedSiteSwitch", { name })}
                  checked={pinned}
                  disabled={Boolean(preset && !pinned && connectors.isPending)}
                  onCheckedChange={(checked) => {
                    onChange(checked ? [...ids, id] : ids.filter((value) => value !== id));
                    if (checked) connect();
                  }}
                />
              </>
            }
          />
        );
      })}
      {dialog}
    </>
  );
}
