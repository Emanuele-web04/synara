import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import {
  SSH_HOSTS_BETA_FEATURE,
  desktopFlavorFromProtocol,
  isBetaFeatureEnabled,
} from "@synara/shared/betaFeatures";

import { useAccount } from "~/hooks/useAccount";
import { accountBillingQueryOptions } from "~/lib/accountReactQuery";
import { readExecutionContext } from "~/lib/hosts/executionContext";
import { isMacNavigatorPlatform } from "~/lib/utils";
import { useAccountDialogStore } from "../account/accountDialogStore";
import { SegmentedPicker } from "../SegmentedPicker";
import { Button } from "../ui/button";
import { ConnectionsOtherComputers } from "./ConnectionsOtherComputers";
import { ConnectionsThisComputer } from "./ConnectionsThisComputer";
import { ConnectionsSshHosts } from "./ConnectionsSshHost";
import { SettingsListRow, SettingsSection } from "./SettingsPanelPrimitives";
import { SYNARA_PLAN_SECTION_ID } from "./BillingSettingsPanel";
import { t } from "~/i18n";
import { Translation } from "~/i18n/Translation";

type ConnectionsTab = "this" | "others" | "ssh";

export function ConnectionsSettingsPanel({
  active,
  billingEnabled,
}: {
  active: boolean;
  billingEnabled: boolean;
}) {
  const [tab, setTab] = useState<ConnectionsTab>("this");
  const navigate = useNavigate();
  const account = useAccount();
  const openSignIn = useAccountDialogStore((store) => store.openSignIn);
  const capability = readExecutionContext()?.controller.capabilities;
  const billingOptions = accountBillingQueryOptions(account.status);
  const billing = useQuery({
    ...billingOptions,
    enabled:
      billingOptions.enabled === true &&
      active &&
      billingEnabled &&
      tab === "this" &&
      capability?.remoteConnections === true,
  });
  if (!active) return null;

  if (capability?.remoteConnections !== true)
    return (
      <SettingsSection title={t("settings:connections")}>
        <SettingsListRow
          title={t("settings:unavailableInThisBuild")}
          description={
            capability?.remoteUnavailableReason ??
            t("settings:updateTheLocalControllerToManageRemoteAccess")
          }
        />
      </SettingsSection>
    );

  if (account.signedOut === true)
    return (
      <SettingsSection title={t("settings:connections")}>
        <SettingsListRow
          title={t("settings:signInToConnectYourDevices")}
          description={t("settings:useTheSameAccountOnThisComputerAnd")}
          actions={
            <Button size="xs" shape="capsule" onClick={openSignIn}>
              {t("settings:signIn")}
            </Button>
          }
        />
      </SettingsSection>
    );
  if (account.me === null)
    return (
      <SettingsSection title={t("settings:connections")}>
        <SettingsListRow
          title={
            account.statusUnavailable
              ? t("settings:yourAccountIsUnavailable")
              : t("settings:checkingYourAccount")
          }
          description={
            account.statusUnavailable
              ? t("settings:synaraCouldNotCheckYourSignInStatus")
              : t("settings:reachingYourAccount")
          }
          actions={
            account.statusUnavailable ? (
              <Button size="xs" shape="capsule" onClick={() => void account.refetchStatus?.()}>
                {t("settings:retry")}
              </Button>
            ) : undefined
          }
        />
      </SettingsSection>
    );

  const computerNoun = isMacNavigatorPlatform() ? "Mac" : t("settings:computerNoun");
  const canViewProPlans =
    billingEnabled &&
    !billing.isError &&
    billing.data?.available &&
    billing.data.access === "none" &&
    billing.data.canCheckout;
  return (
    <div className="space-y-6">
      <SegmentedPicker<ConnectionsTab>
        ariaLabel="Connections"
        variant="buttons"
        value={tab}
        onValueChange={setTab}
        options={[
          { value: "this", label: `Control this ${computerNoun}` },
          { value: "others", label: "Control other devices" },
          { value: "ssh", label: "SSH" },
        ]}
      />
      <div>
        {tab === "this" ? (
          <ConnectionsThisComputer
            computerNoun={computerNoun}
            onRefreshBilling={billingEnabled ? () => void billing.refetch() : undefined}
            onViewProPlans={
              canViewProPlans
                ? () =>
                    void navigate({
                      to: "/settings",
                      search: { section: "usage", target: SYNARA_PLAN_SECTION_ID },
                    })
                : undefined
            }
          />
        ) : tab === "others" ? (
          <ConnectionsOtherComputers />
        ) : (
          <ConnectionsSsh />
        )}
      </div>
    </div>
  );
}

function ConnectionsSsh() {
  const navigate = useNavigate();
  const flavor = desktopFlavorFromProtocol(window.location.protocol, import.meta.env.DEV);
  const showSshSetup =
    !!window.desktopBridge &&
    flavor !== "remote" &&
    isBetaFeatureEnabled(SSH_HOSTS_BETA_FEATURE, flavor);
  return (
    <SettingsSection title="SSH">
      {showSshSetup ? <ConnectionsSshHosts /> : null}
      <SettingsListRow
        title={t("settings:linkAHeadlessMachine")}
        description={t("settings:aMachineWithoutABrowserPrintsAShort")}
        actions={
          <Button
            size="xs"
            shape="capsule"
            variant="subtle"
            onClick={() => void navigate({ to: "/link" })}
          >
            {t("settings:enterACode")}
          </Button>
        }
      />
      <SettingsListRow
        title={t("settings:portForwarding")}
        description={
          <Translation
            message="settings:portForwardingDescription"
            components={{ code: <code className="font-mono text-ui-sm text-foreground" /> }}
          />
        }
      />
    </SettingsSection>
  );
}
