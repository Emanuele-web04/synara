import type {
  AccountDevice,
  HostSession,
  RemoteAccessRequest,
  RemoteTrustedDevice,
} from "@synara/contracts";
import { type ReactNode, useEffect, useState } from "react";

import { useAccount } from "~/hooks/useAccount";
import { useNowMs } from "~/hooks/useNowMs";
import { reportRemoteAccessAllowed } from "~/hooks/useDesktopKeepAwake";
import { useDevices, useHosts, useHostSessions } from "~/hooks/useHosts";
import { useRemoteHostState } from "~/hooks/useRemoteHostState";
import { t } from "~/i18n";
import { accountErrorMessage } from "~/lib/accountLogic";
import { readHostsApi } from "~/lib/hosts/api";
import { readExecutionContext } from "~/lib/hosts/executionContext";
import {
  activeTrustedDevices,
  callRemoteAccess,
  remoteAccessErrorMessage,
} from "~/lib/hosts/remoteAccess";
import { pendingApprovals } from "@synara/shared/remotePairing";
import { RotateCcwIcon } from "~/lib/icons";
import { ensureNativeApi, readNativeApi } from "~/nativeApi";
import { Button } from "../ui/button";
import { DisclosureChevron } from "../ui/DisclosureChevron";
import { DisclosureRegion } from "../ui/DisclosureRegion";
import { IconButton } from "../ui/icon-button";
import { Switch } from "../ui/switch";
import { toastManager } from "../ui/toast";
import { ConnectionsAddDeviceDialog } from "./ConnectionsAddDeviceDialog";
import { DeviceRow, SessionRow, TrustedDeviceRow } from "./ConnectionsRows";
import {
  SettingsCard,
  SettingsListRow,
  SettingsSection,
  SettingsSectionShell,
} from "./SettingsPanelPrimitives";
import { settleAfter } from "~/lib/settle";

function confirmAction(message: string): Promise<boolean> {
  return (readNativeApi() ?? ensureNativeApi()).dialogs.confirm(message);
}

function showAccountActionError(title: string, cause: unknown) {
  return toastManager.add({
    type: "error",
    title,
    description: accountErrorMessage(cause, "Try again in a moment."),
  });
}

// A throw inside a component's try/catch makes React Compiler skip the whole component, so keep it at module scope.
async function revokeAccountSessions(deviceId: AccountDevice["id"]) {
  const result = await readHostsApi()?.remoteAccess?.({
    operation: "revoke-account-sessions",
    deviceId,
  });
  if (result?.kind !== "account-sessions-revoked")
    throw new Error("Account session revocation is unavailable.");
  return result;
}

export function ConnectionsThisComputer({
  computerNoun,
  onRefreshBilling,
  onViewProPlans,
}: {
  computerNoun: string;
  onRefreshBilling?: (() => void) | undefined;
  onViewProPlans?: (() => void) | undefined;
}) {
  const { state, loadError, refresh } = useRemoteHostState();
  const nowMs = useNowMs(true, 30_000);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [allowOverride, setAllowOverride] = useState<boolean | null>(null);
  const [dialog, setDialog] = useState<"add" | "review" | null>(null);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [advancedSeen, setAdvancedSeen] = useState(false);

  const allowConnections = state ? (state.allowConnections ?? true) : null;
  useEffect(() => {
    if (allowConnections !== null) reportRemoteAccessAllowed(allowConnections);
  }, [allowConnections]);

  const perform = async (request: RemoteAccessRequest, failure: string) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    await settleAfter(
      async () => {
        try {
          await callRemoteAccess(request);
          await refresh();
        } catch (cause) {
          setError(remoteAccessErrorMessage(cause, failure));
        }
      },
      () => {
        setBusy(false);
      },
    );
  };

  const setAllow = async (enabled: boolean) => {
    setAllowOverride(enabled);
    await perform(
      { operation: "set-allow-connections", enabled },
      enabled ? "Could not allow connections." : "Could not turn off connections.",
    );
    setAllowOverride(null);
  };

  const revoke = async (device: RemoteTrustedDevice) => {
    if (
      !(await confirmAction(
        `Revoke access for ${device.label}? It will need to be added again to control this ${computerNoun}.`,
      ))
    )
      return;
    await perform(
      { operation: "revoke-device", deviceJkt: device.deviceJkt },
      "Could not revoke access.",
    );
  };

  const repair = async () => {
    const local = readExecutionContext()?.controller;
    if (
      !local ||
      !(await confirmAction(
        `Repair remote access on this ${computerNoun}? Every device loses access and must be added again. Your projects and chats stay here.`,
      ))
    )
      return;
    await perform(
      { operation: "reset-identity", environmentId: local.environmentId },
      "Could not repair remote access.",
    );
  };

  const devices = activeTrustedDevices(state);
  const pending = pendingApprovals(state, nowMs);
  const allowChecked = allowOverride ?? allowConnections ?? true;

  return (
    <>
      <SettingsSectionShell
        title={t("settings:devicesThatCanControlThisComputernoun", { computerNoun })}
        action={
          <div className="flex items-center gap-1.5">
            <IconButton
              label={t("settings:refresh")}
              variant="ghost"
              onClick={() => {
                void refresh();
                onRefreshBilling?.();
              }}
            >
              <RotateCcwIcon className="size-3.5" />
            </IconButton>
            <Button size="xs" shape="capsule" onClick={() => setDialog("add")}>
              {t("settings:connectADevice")}
            </Button>
          </div>
        }
      >
        <SettingsCard>
          {onViewProPlans ? (
            <SettingsListRow
              title={t("settings:synaraAltoPro")}
              description={t("settings:altoIncludesRemoteAccessToThisComputernounLocal", {
                computerNoun,
              })}
              actions={
                <Button size="xs" shape="capsule" variant="subtle" onClick={onViewProPlans}>
                  {t("settings:viewAltoPlans")}
                </Button>
              }
            />
          ) : null}
          <SettingsListRow
            title={t("settings:allowConnections")}
            description={
              allowChecked ? undefined : t("settings:devicesBelowCantConnectUntilYouTurnThis")
            }
            actions={
              <Switch
                checked={allowChecked}
                disabled={busy || state === null}
                aria-label={t("settings:allowConnections")}
                onCheckedChange={(next) => void setAllow(next)}
              />
            }
          />
          {pending.length > 0 ? (
            <SettingsListRow
              title={
                pending.length === 1
                  ? t("settings:pendingdevicelabelIsWaitingForApproval", {
                      pendingDeviceLabel: pending[0]!.pendingDevice.label,
                    })
                  : t("settings:countDevicesAreWaitingForApproval", { count: pending.length })
              }
              actions={
                <Button
                  size="xs"
                  shape="capsule"
                  variant="subtle"
                  onClick={() => setDialog("review")}
                >
                  {t("settings:review")}
                </Button>
              }
            />
          ) : null}
          {devices.map((device) => (
            <TrustedDeviceRow
              key={device.deviceJkt}
              device={device}
              busy={busy}
              onRevoke={() => void revoke(device)}
            />
          ))}
          {state !== null && devices.length === 0 ? (
            <SettingsListRow
              title={
                <span className="font-normal text-muted-foreground">
                  {t("settings:noDevicesYet")}
                </span>
              }
              description={t("settings:addYourIphoneOrIpadToControlThis", { computerNoun })}
            />
          ) : null}
          {state?.rootNeedsRepair ? (
            <SettingsListRow
              title={t("settings:remoteAccessNeedsRepair")}
              description={t("settings:devicesCantVerifyThisComputerUntilItIs")}
              actions={
                <Button
                  size="xs"
                  shape="capsule"
                  variant="subtle"
                  disabled={busy}
                  onClick={() => void repair()}
                >
                  {t("settings:repair")}
                </Button>
              }
            />
          ) : null}
        </SettingsCard>
        {error || (loadError && state === null) ? (
          <p role="alert" className="px-2 text-ui text-destructive">
            {error ?? loadError}
          </p>
        ) : null}
      </SettingsSectionShell>

      <section className="mt-6">
        <button
          type="button"
          className="flex cursor-pointer items-center gap-1.5 px-2 text-ui-sm text-muted-foreground transition-colors hover:text-foreground"
          aria-expanded={advancedOpen}
          onClick={() => {
            setAdvancedOpen((open) => !open);
            setAdvancedSeen(true);
          }}
        >
          <DisclosureChevron open={advancedOpen} />
          {t("settings:advanced")}
        </button>
        <DisclosureRegion open={advancedOpen}>
          {advancedSeen ? <AccountAdvanced /> : null}
        </DisclosureRegion>
      </section>

      <ConnectionsAddDeviceDialog
        open={dialog !== null}
        onOpenChange={(open) => {
          if (!open) setDialog(null);
        }}
        createCode={dialog === "add"}
        state={state}
        loadError={loadError}
        onChanged={refresh}
        computerNoun={computerNoun}
      />
    </>
  );
}

function AccountAdvanced() {
  const account = useAccount();
  const remote = useHosts({ enabled: true });
  const devices = useDevices({ enabled: true });
  const sessions = useHostSessions({ enabled: true });
  const localHost = remote.enrollment?.host
    ? (remote.hosts.find((host) => host.id === remote.enrollment?.host?.id) ?? null)
    : null;

  const unlink = async () => {
    if (
      !(await confirmAction(
        "Unlink this machine?\n\nIts key is removed from your account and other devices' sessions to it end. Synara keeps working locally.",
      ))
    )
      return;
    try {
      await remote.unlinkLocalHost.mutateAsync();
      toastManager.add({
        type: "success",
        title: "Machine unlinked",
        description: "This machine is no longer reachable from your other devices.",
      });
    } catch (cause) {
      showAccountActionError("Could not unlink this machine", cause);
    }
  };

  const revokeDevice = async (device: AccountDevice) => {
    if (
      !(await confirmAction(
        `Revoke ${device.displayName}?\n\nThis blocks new remote connections for this device key. Online hosts receive a revocation; an offline host may keep an existing session until it expires. Account sign-in sessions are managed separately.`,
      ))
    )
      return;
    try {
      await devices.revokeDevice.mutateAsync({ deviceId: device.id });
      toastManager.add({
        type: "success",
        title: "Device revoked",
        description:
          "New connections are blocked. Offline hosts may retain existing sessions until authorization expires.",
      });
    } catch (cause) {
      showAccountActionError("Could not revoke device", cause);
    }
  };

  const signOutDevice = async (device: AccountDevice) => {
    if (
      !(await confirmAction(
        `Sign out account sessions on ${device.displayName}? This does not revoke its locally paired device key. Existing remote sessions end when their authorization expires unless you also revoke the device.`,
      ))
    )
      return;
    try {
      const result = await revokeAccountSessions(device.id);
      toastManager.add({
        type: result.pending ? "warning" : "success",
        title: result.pending ? "Sign-out delivery pending" : "Account sessions signed out",
        description: `${result.confirmed} confirmed; ${result.pending} awaiting the identity provider. ${result.pending ? "You can retry this action." : "The device key is unchanged."}`,
      });
    } catch (cause) {
      showAccountActionError("Could not sign out account sessions", cause);
    }
  };

  const endSession = async (session: HostSession) => {
    if (
      !(await confirmAction(
        `End this session?\n\nUser ${session.userId} will be disconnected from this machine immediately.`,
      ))
    )
      return;
    try {
      await sessions.endSession.mutateAsync({ sessionId: session.id });
      toastManager.add({
        type: "success",
        title: "Session ended",
        description: "The remote connection was closed.",
      });
    } catch (cause) {
      showAccountActionError("Could not end session", cause);
    }
  };

  return (
    <div className="pt-1">
      {remote.enrollment?.host ? (
        <SettingsSection title={t("settings:thisMachineOnYourAccount")}>
          <SettingsListRow
            title={remote.enrollment.host.name}
            description={t("settings:signingOutUnlinksItAutomaticallySynaraKeepsWorking")}
            actions={
              <Button
                size="xs"
                shape="capsule"
                variant="destructive-outline"
                disabled={remote.unlinkLocalHost.isPending}
                onClick={() => void unlink()}
              >
                {remote.unlinkLocalHost.isPending ? t("settings:unlinking") : t("settings:unlink")}
              </Button>
            }
          />
          {localHost && remote.canManageHost(localHost) ? (
            <SettingsListRow
              title={t("settings:shareWithYourWorkspace")}
              description={t("settings:membersOfYourWorkspaceCanSeeAndUse")}
              actions={
                <Switch
                  checked={localHost.discoverable}
                  disabled={remote.setDiscoverable.isPending}
                  aria-label={t("settings:shareThisMachineWithYourWorkspace")}
                  onCheckedChange={(discoverable) =>
                    void remote.setDiscoverable
                      .mutateAsync({ hostId: localHost.id, discoverable })
                      .catch((cause: unknown) =>
                        showAccountActionError(
                          discoverable ? "Could not share host" : "Could not stop sharing host",
                          cause,
                        ),
                      )
                  }
                />
              }
            />
          ) : null}
        </SettingsSection>
      ) : null}

      <SettingsSection title={t("settings:accountDevices")}>
        <QueryRows
          query={devices.devicesQuery}
          loading="Loading devices…"
          failure="Could not load your devices."
          empty="No devices are registered on this account yet."
          count={devices.devices.length}
        >
          {devices.devices.map((device) => (
            <DeviceRow
              key={device.id}
              device={device}
              busy={devices.revokeDevice.isPending}
              onRevoke={() => void revokeDevice(device)}
              onRevokeAccountSessions={() => void signOutDevice(device)}
            />
          ))}
        </QueryRows>
      </SettingsSection>

      <SettingsSection title={t("settings:activeSessions")}>
        <QueryRows
          query={sessions.sessionsQuery}
          loading="Loading sessions…"
          failure="Could not load active sessions."
          empty="Nobody is connected to this machine right now."
          count={sessions.sessions.length}
        >
          {sessions.sessions.map((session) => {
            const device = devices.devices.find((entry) => entry.jkt === session.deviceJkt);
            return (
              <SessionRow
                key={session.id}
                session={session}
                userLabel={
                  account.me?.id === session.userId ? account.me.name : `User ${session.userId}`
                }
                deviceLabel={device?.displayName ?? "Unknown device"}
                busy={sessions.endSession.isPending}
                onEnd={() => void endSession(session)}
              />
            );
          })}
        </QueryRows>
      </SettingsSection>
    </div>
  );
}

function QueryRows({
  query,
  loading,
  failure,
  empty,
  count,
  children,
}: {
  query: { isPending: boolean; error: unknown };
  loading: string;
  failure: string;
  empty: string;
  count: number;
  children: ReactNode;
}) {
  if (query.isPending) return <SettingsListRow title={<Muted>{loading}</Muted>} />;
  if (query.error)
    return (
      <SettingsListRow
        title={<Muted>{failure}</Muted>}
        description={
          <span className="text-destructive">{accountErrorMessage(query.error, failure)}</span>
        }
      />
    );
  if (count === 0) return <SettingsListRow title={<Muted>{empty}</Muted>} />;
  return <>{children}</>;
}

function Muted({ children }: { children: ReactNode }) {
  return <span className="font-normal text-muted-foreground">{children}</span>;
}
