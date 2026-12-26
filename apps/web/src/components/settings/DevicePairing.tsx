import { useEffect, useRef, useState } from "react";

import { useAccount } from "~/hooks/useAccount";
import {
  activeTrustedDevices,
  callRemoteAccess,
  countdownLabel,
  remoteAccessErrorMessage,
  type RemoteHostState,
  type RemotePairingCode,
} from "~/lib/hosts/remoteAccess";
import { pendingApprovals, remotePairingLink } from "@synara/shared/remotePairing";
import { Button } from "../ui/button";
import { RemoteDeviceIcon } from "./ConnectionsRows";
import { settleAfter } from "~/lib/settle";
import { t } from "~/i18n";

export type PendingDeviceApproval = ReturnType<typeof pendingApprovals>[number];

export type DevicePairingView = "approval" | "joined" | "code" | "empty";

export const DEVICE_PAIRING_CARD_CLASS_NAME = "rounded-[20px] border border-border bg-foreground/2";

export function useDevicePairing({
  createCode,
  state,
  loadError,
  onChanged,
}: {
  createCode: boolean;
  state: RemoteHostState | null;
  loadError: string | null;
  onChanged: () => Promise<void>;
}) {
  const account = useAccount();
  const [invitation, setInvitation] = useState<RemotePairingCode | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [codeRequested, setCodeRequested] = useState(false);
  const [now, setNow] = useState(Date.now);
  const [openedAt] = useState(Date.now);
  const mounted = useRef(true);
  const initialCodeRequested = useRef(false);

  const run = async (work: () => Promise<void>, failure: string) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    await settleAfter(
      async () => {
        try {
          await work();
          await onChanged();
        } catch (cause) {
          if (mounted.current) setError(remoteAccessErrorMessage(cause, failure));
        }
      },
      () => {
        if (mounted.current) setBusy(false);
      },
    );
  };

  const pending = pendingApprovals(state, now);
  const joined = activeTrustedDevices(state).filter(
    (device) => Date.parse(device.approvedAt) >= openedAt,
  );
  const shownStatus = invitation
    ? state?.invitations.find((entry) => entry.inviteId === invitation.inviteId)
    : undefined;
  const used = Boolean(
    shownStatus && (shownStatus.revoked || shownStatus.approved || shownStatus.pendingDevice),
  );
  const remaining = invitation && !used ? countdownLabel(invitation.expiresAt, now) : null;

  // A live code being replaced is withdrawn first so only the one on screen stays redeemable, and is cleared before the new request.
  const newCode = () => {
    if (state === null) return onChanged();
    return run(async () => {
      if (invitation && remaining) {
        await callRemoteAccess({ operation: "cancel-invitation", inviteId: invitation.inviteId });
      }
      if (mounted.current) setInvitation(null);
      const result = await callRemoteAccess({ operation: "create-code" });
      if (mounted.current && result.kind === "pairing-code") setInvitation(result);
    }, "Could not create a pairing code.");
  };

  const approve = (entry: PendingDeviceApproval) =>
    run(async () => {
      await callRemoteAccess({
        operation: "approve",
        inviteId: entry.inviteId,
        deviceJkt: entry.pendingDevice.deviceJkt,
      });
    }, "Could not approve the device.");

  const reject = (entry: PendingDeviceApproval) =>
    run(async () => {
      await callRemoteAccess({ operation: "cancel-invitation", inviteId: entry.inviteId });
    }, "Could not reject the request.");

  useEffect(() => {
    mounted.current = true;
    const countdown = setInterval(() => setNow(Date.now()), 1_000);
    return () => {
      mounted.current = false;
      clearInterval(countdown);
    };
  }, []);

  const hostStateLoaded = state !== null;
  const noPending = pending.length === 0;
  useEffect(() => {
    if (!createCode || !hostStateLoaded || !noPending || busy || initialCodeRequested.current)
      return;
    initialCodeRequested.current = true;
    setCodeRequested(true);
    void newCode();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [createCode, hostStateLoaded, noPending, busy]);

  const qrLink =
    invitation && remaining
      ? remotePairingLink(
          account.status?.state === "signed-in" ? account.status.accountAuthority : undefined,
          invitation,
        )
      : null;

  const view: DevicePairingView = !noPending
    ? "approval"
    : joined.length > 0
      ? "joined"
      : createCode
        ? "code"
        : "empty";

  return {
    view,
    pending,
    joined,
    invitation,
    remaining,
    used,
    qrLink,
    email: account.me?.email ?? null,
    busy,
    error: error ?? (state === null ? loadError : null),
    codeRequested,
    newCode,
    approve,
    reject,
  };
}

export function PendingDeviceApprovalCard({
  entry,
  computerNoun,
  busy,
  onApprove,
  onReject,
}: {
  entry: PendingDeviceApproval;
  computerNoun: string;
  busy: boolean;
  onApprove: () => void;
  onReject: () => void;
}) {
  return (
    <div className={`${DEVICE_PAIRING_CARD_CLASS_NAME} space-y-3.5 p-4`}>
      <div className="flex items-center gap-3">
        <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-secondary text-foreground">
          <RemoteDeviceIcon label={entry.pendingDevice.label} />
        </span>
        <div className="min-w-0">
          <p
            className="truncate text-ui font-medium text-foreground"
            title={entry.pendingDevice.label}
          >
            {entry.pendingDevice.label}
          </p>
          <p className="text-ui-sm text-muted-foreground">
            {t("settings:wantsToControlThis", { computerNoun })}
          </p>
        </div>
      </div>
      <div className="space-y-1.5 border-t border-border pt-3">
        <p className="text-ui-xs text-muted-foreground">
          {t("settings:theDeviceShouldShowThisFingerprint")}
        </p>
        <code className="block font-mono text-ui-xs break-all text-foreground">
          {entry.pendingDevice.deviceJkt}
        </code>
      </div>
      <div className="flex gap-2">
        <Button
          shape="capsule"
          variant="subtle"
          className="flex-1"
          disabled={busy}
          onClick={onReject}
        >
          {t("settings:reject")}
        </Button>
        <Button shape="capsule" className="flex-1" disabled={busy} onClick={onApprove}>
          {t("settings:approve")}
        </Button>
      </div>
    </div>
  );
}

export function PairingCode({ code }: { code: string }) {
  return (
    <div className="flex flex-col items-center gap-2.5">
      <span className="text-ui-xs font-medium text-muted-foreground">
        {t("settings:pairingCode")}
      </span>
      <span className="font-mono text-4xl font-medium tracking-[0.12em] text-foreground">
        {code}
      </span>
    </div>
  );
}
