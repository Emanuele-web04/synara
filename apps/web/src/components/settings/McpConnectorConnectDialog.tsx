import { MCP_CONNECTOR_CLIENT_REQUIRED_ERROR_CODE, type McpConnector } from "@synara/contracts";
import {
  findMcpConnectorPreset,
  type McpConnectorPreset,
  normalizeMcpConnectorUrl,
} from "@synara/shared/mcpConnectors";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useState } from "react";

import { AppIconTile, ConnectorDots } from "~/components/AppIconTile";
import { ConnectorIcon } from "~/components/ConnectorIcon";
import { SynaraLogo } from "@synara/profile-ui/logo";
import { Button } from "~/components/ui/button";
import { CopyTextButton } from "~/components/ui/copyTextButton";
import {
  Dialog,
  dialogFieldLabelClassName,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { Input } from "~/components/ui/input";
import { Spinner } from "~/components/ui/spinner";
import { readableBrandColor } from "~/lib/brandIcons";
import { toastManager } from "~/components/ui/toast";
import { MCP_CONNECTORS_QUERY_KEY, mcpConnectorsQueryOptions } from "~/lib/mcpConnectorsReactQuery";
import { ArrowUpRightIcon } from "~/lib/icons";
import { ensureNativeApi } from "~/nativeApi";

import { mcpConnectorArtwork } from "./McpConnectorGlyph";
import { SettingsCard } from "./SettingsPanelPrimitives";
import { Translation } from "~/i18n/Translation";
import { useTranslation } from "~/i18n";

const SIGN_IN_TIMEOUT_MS = 10 * 60_000;

export interface McpConnectorTarget {
  readonly presetId: string | null;
  readonly name: string;
  readonly url: string;
  readonly docsUrl: string | null;
  readonly requiresOwnApp?: boolean;
  readonly reuseSavedClient?: boolean;
  readonly appSetupUrl?: string | null;
}

export function presetTarget(preset: McpConnectorPreset): McpConnectorTarget {
  return {
    presetId: preset.id,
    name: preset.name,
    url: preset.url,
    docsUrl: preset.docsUrl,
    ...(preset.requiresOwnApp ? { requiresOwnApp: true } : {}),
    appSetupUrl: preset.appSetupUrl ?? null,
  };
}

export function connectorPreset(connector: McpConnector): McpConnectorPreset | undefined {
  return connector.presetId ? findMcpConnectorPreset(connector.presetId) : undefined;
}

export function connectorTarget(
  connector: Exclude<McpConnector, { transport: "stdio" }>,
): McpConnectorTarget {
  const preset = connectorPreset(connector);
  return preset
    ? {
        ...presetTarget(preset),
        requiresOwnApp: connector.usesOwnOAuthApp === true,
        reuseSavedClient: true,
      }
    : {
        presetId: null,
        name: connector.name,
        url: connector.url,
        docsUrl: null,
        requiresOwnApp: connector.usesOwnOAuthApp === true,
        reuseSavedClient: true,
      };
}

export function useMcpConnectorDialog() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [target, setTarget] = useState<McpConnectorTarget | null>(null);
  const onConnected = useCallback(
    (connector: McpConnector) => {
      setTarget(null);
      void queryClient.invalidateQueries({ queryKey: MCP_CONNECTORS_QUERY_KEY });
      toastManager.add({
        type: "success",
        title:
          connector.status === "unreachable"
            ? t("settings:connectorSaved", { name: connector.name })
            : t("settings:connectorConnected", { name: connector.name }),
        description:
          connector.status === "unreachable"
            ? t("settings:connectorStartServer")
            : t("settings:connectorToolsNewChats"),
      });
    },
    [queryClient, t],
  );

  return {
    setTarget,
    onConnected,
    dialog: (
      <McpConnectorConnectDialog
        target={target}
        onOpenChange={(open) => {
          if (!open) setTarget(null);
        }}
        onConnected={onConnected}
      />
    ),
  };
}

function isClientRequiredError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    error.code === MCP_CONNECTOR_CLIENT_REQUIRED_ERROR_CODE
  );
}

const NEUTRAL_GLOW = "color-mix(in srgb, var(--foreground) 38%, transparent)";

function ConsentSection(props: { title: string; children: React.ReactNode }) {
  return (
    <div className="px-4 py-3.5">
      <h3 className="text-ui-lg font-medium text-foreground">{props.title}</h3>
      <p className="mt-1 text-ui leading-relaxed text-muted-foreground">{props.children}</p>
    </div>
  );
}

function isTargetConnected(
  connectors: ReadonlyArray<McpConnector> | undefined,
  target: McpConnectorTarget,
  sinceMs: number,
): McpConnector | undefined {
  const normalized = normalizeMcpConnectorUrl(target.url);
  const url = normalized.ok ? normalized.url : target.url;
  return connectors?.find(
    (connector) =>
      connector.transport !== "stdio" &&
      connector.url === url &&
      connector.status === "connected" &&
      Date.parse(connector.updatedAt) >= sinceMs,
  );
}

export function McpConnectorConnectDialog(props: {
  target: McpConnectorTarget | null;
  onOpenChange: (open: boolean) => void;
  onConnected: (connector: McpConnector) => void;
}) {
  const { t } = useTranslation();
  const { target, onConnected } = props;
  const [error, setError] = useState<string | null>(null);
  const [waitingSince, setWaitingSince] = useState<number | null>(null);
  const [askForOwnApp, setAskForOwnApp] = useState(false);
  const [clientId, setClientId] = useState("");
  const [clientSecret, setClientSecret] = useState("");
  const needsOwnApp = askForOwnApp || target?.requiresOwnApp === true;

  const targetUrl = target?.url;
  const [formTargetUrl, setFormTargetUrl] = useState(targetUrl);
  if (formTargetUrl !== targetUrl) {
    setFormTargetUrl(targetUrl);
    setError(null);
    setWaitingSince(null);
    setAskForOwnApp(false);
    setClientId("");
    setClientSecret("");
  }

  const setupQuery = useQuery({
    queryKey: ["server", "mcpConnectorSetup"],
    queryFn: () => ensureNativeApi().server.getMcpConnectorSetup(),
    enabled: needsOwnApp,
    staleTime: Infinity,
    retry: false,
  });

  const connectMutation = useMutation({
    mutationFn: (input: McpConnectorTarget) => {
      const ownApp = clientId.trim()
        ? {
            clientId: clientId.trim(),
            ...(clientSecret.trim() ? { clientSecret: clientSecret.trim() } : {}),
          }
        : {};
      return ensureNativeApi().server.connectMcpConnector(
        input.presetId
          ? { presetId: input.presetId, ...ownApp }
          : { url: input.url, name: input.name, ...ownApp },
      );
    },
  });

  const listQuery = useQuery({
    ...mcpConnectorsQueryOptions(),
    enabled: waitingSince !== null,
    refetchInterval: waitingSince !== null ? 1_500 : false,
  });

  useEffect(() => {
    if (waitingSince === null || !target) return;
    const connected = isTargetConnected(listQuery.data, target, waitingSince);
    if (connected) {
      setWaitingSince(null);
      onConnected(connected);
      return;
    }
    const timer = window.setTimeout(
      () => {
        setWaitingSince(null);
        setError(t("settings:connectorSignInTimeout", { name: target.name }));
      },
      Math.max(0, waitingSince + SIGN_IN_TIMEOUT_MS - Date.now()),
    );
    return () => window.clearTimeout(timer);
  }, [listQuery.data, onConnected, target, waitingSince, t]);

  const start = async () => {
    if (!target) return;
    setError(null);
    const startedAt = Date.now();
    try {
      const result = await connectMutation.mutateAsync(target);
      if (result.connector) {
        onConnected(result.connector);
        return;
      }
      if (result.authorizationUrl) {
        setWaitingSince(startedAt);
        await ensureNativeApi().shell.openExternal(result.authorizationUrl);
      }
    } catch (cause) {
      setWaitingSince(null);
      if (isClientRequiredError(cause) && !needsOwnApp) {
        setAskForOwnApp(true);
        return;
      }
      setError(
        cause instanceof Error
          ? cause.message
          : t("settings:connectorConnectFailed", { name: target.name }),
      );
    }
  };

  const brandColor = readableBrandColor(mcpConnectorArtwork(target?.presetId ?? null).color);
  const busy = connectMutation.isPending || waitingSince !== null;
  const missingOwnApp = needsOwnApp && !target?.reuseSavedClient && !clientId.trim();
  const name = target?.name ?? "";

  return (
    <Dialog
      open={target !== null}
      onOpenChange={(open) => {
        if (!open) setWaitingSince(null);
        props.onOpenChange(open);
      }}
    >
      <DialogPopup className="max-w-[440px]">
        {target ? (
          <div className="flex min-h-0 flex-col items-center gap-5 overflow-y-auto px-6 pt-9 pb-6">
            <span className="flex items-center gap-3" aria-hidden="true">
              <AppIconTile
                size="xl"
                glow="right"
                glowColor={NEUTRAL_GLOW}
                className="bg-black text-white"
              >
                <SynaraLogo className="size-8 text-white" />
              </AppIconTile>
              <ConnectorDots
                size="xl"
                dotClassNames={["bg-foreground/20", "bg-foreground/20", "bg-foreground/20"]}
              />
              <AppIconTile
                size="xl"
                glow="left"
                glowColor={
                  brandColor ? `color-mix(in srgb, ${brandColor} 60%, transparent)` : NEUTRAL_GLOW
                }
                className="bg-background"
              >
                <ConnectorIcon name={target.name} url={target.url} className="size-8" />
              </AppIconTile>
            </span>

            <DialogTitle className="text-center text-2xl">
              {t("settings:connectorConnectTitle", { name })}
            </DialogTitle>

            <SettingsCard className="w-full">
              <ConsentSection title={t("settings:connectorControlTitle")}>
                {t("settings:connectorControlDescription", { name })}
              </ConsentSection>
              <ConsentSection title={t("settings:connectorRiskTitle")}>
                {t("settings:connectorRiskDescription", { name })}
              </ConsentSection>
              <ConsentSection title={t("settings:connectorDataTitle")}>
                {t("settings:connectorDataDescription", { name })}
                {target.docsUrl ? (
                  <>
                    {" "}
                    <button
                      type="button"
                      className="rounded-sm text-foreground underline decoration-muted-foreground/40 underline-offset-[3px] hover:decoration-current focus-visible:outline-2 focus-visible:outline-ring"
                      onClick={() => {
                        const url = target.docsUrl;
                        if (url) void ensureNativeApi().shell.openExternal(url);
                      }}
                    >
                      {t("common:learnMore")}
                    </button>
                  </>
                ) : null}
              </ConsentSection>
            </SettingsCard>

            {needsOwnApp ? (
              <SettingsCard className="w-full">
                <div className="space-y-3 px-4 py-3.5">
                  <div>
                    <h3 className="text-ui-lg font-medium text-foreground">
                      {t("settings:connectorOwnAppTitle", { name })}
                    </h3>
                    <p className="mt-1 text-ui leading-relaxed text-muted-foreground">
                      <Translation
                        message="settings:connectorOwnAppDescription"
                        values={{ name }}
                        components={{
                          appLink: target.appSetupUrl ? (
                            <button
                              type="button"
                              className="rounded-sm text-foreground underline decoration-muted-foreground/40 underline-offset-[3px] hover:decoration-current focus-visible:outline-2 focus-visible:outline-ring"
                              onClick={() => {
                                const url = target.appSetupUrl;
                                if (url) void ensureNativeApi().shell.openExternal(url);
                              }}
                            />
                          ) : (
                            <span />
                          ),
                        }}
                      />
                    </p>
                  </div>
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className={dialogFieldLabelClassName}>
                        {t("settings:connectorRedirectUrl")}
                      </span>
                      {setupQuery.data ? (
                        <CopyTextButton text={setupQuery.data.redirectUrl} label="URL" />
                      ) : null}
                    </div>
                    <Input
                      readOnly
                      value={setupQuery.data?.redirectUrl ?? ""}
                      aria-label={t("settings:connectorRedirectUrl")}
                    />
                  </div>
                  <label className="block space-y-1.5">
                    <span className={dialogFieldLabelClassName}>
                      {t("settings:connectorClientId")}
                    </span>
                    <Input
                      value={clientId}
                      maxLength={256}
                      autoComplete="off"
                      onChange={(event) => setClientId(event.target.value)}
                    />
                  </label>
                  <label className="block space-y-1.5">
                    <span className={dialogFieldLabelClassName}>
                      {t("settings:connectorClientSecret")}
                    </span>
                    <Input
                      type="password"
                      value={clientSecret}
                      maxLength={512}
                      autoComplete="off"
                      onChange={(event) => setClientSecret(event.target.value)}
                    />
                  </label>
                </div>
              </SettingsCard>
            ) : null}

            {error ? (
              <p role="alert" className="w-full text-center text-ui leading-snug text-destructive">
                {error}
              </p>
            ) : null}

            <div className="flex w-full flex-col items-center gap-2">
              <Button
                variant="prominent"
                shape="capsule"
                size="xl"
                className="w-full hover:scale-100"
                disabled={busy || missingOwnApp}
                onClick={() => {
                  void start();
                }}
              >
                {busy ? (
                  <>
                    <Spinner />
                    {waitingSince !== null
                      ? t("settings:connectorWaiting", { name })
                      : t("computer:connecting")}
                  </>
                ) : (
                  <>
                    {t("settings:connectorContinue", { name })}
                    <ArrowUpRightIcon />
                  </>
                )}
              </Button>
              {waitingSince !== null ? (
                <p className="text-center text-ui-sm text-muted-foreground">
                  {t("settings:connectorFinishSignIn")}
                </p>
              ) : null}
            </div>
          </div>
        ) : null}
      </DialogPopup>
    </Dialog>
  );
}
