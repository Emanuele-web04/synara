// FILE: ConnectionsSettingsPanel.tsx
// Purpose: The Connections pane — three tabs: devices that control this computer,
//          computers this one controls, and SSH.
// Layer: Settings UI components
// Exports: ConnectionsSettingsPanel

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
      <SettingsSection title="Connections">
        <SettingsListRow
          title="Unavailable in this build"
          description={
            capability?.remoteUnavailableReason ??
            "Update the local controller to manage remote access."
          }
        />
      </SettingsSection>
    );

  // Only an authoritative signed-out answer asks for a sign-in. An unanswered
  // read (launch, wake from sleep, a network blip) keeps this section neutral,
  // so a live session is never presented as a lost one.
  if (account.signedOut === true)
    return (
      <SettingsSection title="Connections">
        <SettingsListRow
          title="Sign in to connect your devices"
          description="Use the same account on this computer and on the devices that control it."
          actions={
            <Button size="xs" shape="capsule" onClick={openSignIn}>
              Sign in
            </Button>
          }
        />
      </SettingsSection>
    );
  if (account.me === null)
    return (
      <SettingsSection title="Connections">
        <SettingsListRow
          title={
            account.statusUnavailable ? "Your account is unavailable" : "Checking your account…"
          }
          description={
            account.statusUnavailable
              ? "Synara could not reach your account. Your session is still stored on this computer."
              : "Reaching your account…"
          }
          actions={
            account.statusUnavailable ? (
              <Button size="xs" shape="capsule" onClick={() => void account.refetchStatus?.()}>
                Retry
              </Button>
            ) : undefined
          }
        />
      </SettingsSection>
    );

  const computerNoun = isMacNavigatorPlatform() ? "Mac" : "computer";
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
  // Remote releases publish no SSH runtime; the server refuses SSH setup there too.
  const showSshSetup =
    !!window.desktopBridge &&
    flavor !== "remote" &&
    isBetaFeatureEnabled(SSH_HOSTS_BETA_FEATURE, flavor);
  return (
    <SettingsSection title="SSH">
      {showSshSetup ? <ConnectionsSshHosts /> : null}
      <SettingsListRow
        title="Link a headless machine"
        description="A machine without a browser prints a short code. Enter it here to link it to your account."
        actions={
          <Button
            size="xs"
            shape="capsule"
            variant="subtle"
            onClick={() => void navigate({ to: "/link" })}
          >
            Enter a code
          </Button>
        }
      />
      <SettingsListRow
        title="Port forwarding"
        description={
          <>
            Start Synara on the remote machine with{" "}
            <code className="font-mono text-ui-sm text-foreground">--ssh-forward-port</code>, then
            forward that port over SSH. Synara does not set up SSH keys or routes for you.
          </>
        }
      />
    </SettingsSection>
  );
}
