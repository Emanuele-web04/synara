import { useState } from "react";

import { remoteDeviceKind, type RemoteHostState } from "~/lib/hosts/remoteAccess";
import { ClockIcon, RefreshCwIcon } from "~/lib/icons";
import { SegmentedPicker } from "../SegmentedPicker";
import { Button } from "../ui/button";
import { CopyTextButton } from "../ui/copyTextButton";
import {
  Dialog,
  DialogDescription,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Spinner } from "../ui/spinner";
import { type AddDeviceHeroVariant, ConnectionsAddDeviceHero } from "./ConnectionsAddDeviceHero";
import { RootFingerprint } from "./ConnectionsRows";
import {
  DEVICE_PAIRING_CARD_CLASS_NAME as CARD_CLASS_NAME,
  PairingCode,
  PendingDeviceApprovalCard,
  useDevicePairing,
} from "./DevicePairing";
import { PairingQrCode } from "./PairingQrCode";
import { t } from "~/i18n";
import { Translation } from "~/i18n/Translation";

type DeviceTab = "phone" | "computer";

const DEVICE_TABS = [
  { value: "phone", label: "Phone or iPad" },
  { value: "computer", label: "Computer" },
] as const;

const HELP_TEXT_CLASS_NAME = "text-center text-ui-sm leading-relaxed text-muted-foreground";

export function ConnectionsAddDeviceDialog({
  open,
  onOpenChange,
  createCode,
  state,
  loadError,
  onChanged,
  computerNoun,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  createCode: boolean;
  state: RemoteHostState | null;
  loadError: string | null;
  onChanged: () => Promise<void>;
  computerNoun: string;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {open ? (
        <AddDeviceDialogContent
          createCode={createCode}
          state={state}
          loadError={loadError}
          onChanged={onChanged}
          onClose={() => onOpenChange(false)}
          computerNoun={computerNoun}
        />
      ) : null}
    </Dialog>
  );
}

function AddDeviceDialogContent({
  createCode,
  state,
  loadError,
  onChanged,
  onClose,
  computerNoun,
}: {
  createCode: boolean;
  state: RemoteHostState | null;
  loadError: string | null;
  onChanged: () => Promise<void>;
  onClose: () => void;
  computerNoun: string;
}) {
  const [tab, setTab] = useState<DeviceTab>("phone");
  const {
    view,
    pending,
    joined,
    invitation,
    remaining,
    used,
    qrLink,
    email,
    busy,
    error,
    codeRequested,
    newCode,
    approve,
    reject,
  } = useDevicePairing({ createCode, state, loadError, onChanged });
  const firstPending = pending[0];

  const hero: AddDeviceHeroVariant =
    view === "joined"
      ? "linked"
      : view === "approval" && firstPending
        ? remoteDeviceKind(firstPending.pendingDevice.label) === "computer"
          ? "computer"
          : "phone"
        : view === "code" && tab === "computer"
          ? "computer"
          : "phone";
  const joinedNames = joined.map((device) => device.label).join(", ");

  return (
    <DialogPopup className="max-w-[440px] overflow-hidden">
      <ConnectionsAddDeviceHero variant={hero} computerNoun={computerNoun} />
      <DialogHeader className="items-center px-7 pt-5 text-center">
        {view === "approval" ? (
          <>
            <DialogTitle>
              {pending.length === 1
                ? t("settings:approveThisDevice")
                : t("settings:approveTheseDevices")}
            </DialogTitle>
            <DialogDescription>
              {pending.length === 1
                ? t("settings:aDeviceUsedYourPairingCodeApproveIt")
                : t("settings:devicesUsedYourPairingCodesApproveEachOnly")}
            </DialogDescription>
          </>
        ) : view === "joined" ? (
          <>
            <DialogTitle>
              {t("settings:devicesConnected", { names: joinedNames, count: joined.length })}
            </DialogTitle>
            <DialogDescription>
              {t("settings:devicesCanNowControl", { computerNoun, count: joined.length })}
            </DialogDescription>
          </>
        ) : view === "code" ? (
          <>
            <DialogTitle>{t("settings:connectADeviceToThis", { computerNoun })}</DialogTitle>
            <DialogDescription>
              {email ? (
                <Translation
                  message="settings:useSameAccountOnBoth"
                  values={{ email }}
                  components={{ email: <span className="font-medium break-all text-foreground" /> }}
                />
              ) : (
                t("settings:useTheSameSynaraAccountOnBothDevices")
              )}
            </DialogDescription>
          </>
        ) : (
          <>
            <DialogTitle>{t("settings:noRequestsWaiting")}</DialogTitle>
            <DialogDescription>
              {t("settings:devicesThatUseYourCodeAndStillNeed")}
            </DialogDescription>
          </>
        )}
      </DialogHeader>
      <DialogPanel className="space-y-4 px-7 pt-4! pb-7">
        {view === "approval"
          ? pending.map((entry) => (
              <PendingDeviceApprovalCard
                key={entry.inviteId}
                entry={entry}
                computerNoun={computerNoun}
                busy={busy}
                onApprove={() => void approve(entry)}
                onReject={() => void reject(entry)}
              />
            ))
          : null}

        {view === "code" ? (
          <>
            <SegmentedPicker<DeviceTab>
              ariaLabel="Device to connect"
              value={tab}
              onValueChange={setTab}
              options={DEVICE_TABS}
            />
            <div className={`${CARD_CLASS_NAME} px-4 pt-4.5 pb-3`}>
              <div className="relative flex h-56 items-center justify-center">
                {invitation ? (
                  <div
                    className={
                      remaining
                        ? "flex w-full justify-center"
                        : "pointer-events-none flex w-full justify-center opacity-10 blur-[2px]"
                    }
                    aria-hidden={remaining ? undefined : true}
                  >
                    {tab === "phone" && qrLink ? (
                      <PairingQrCode
                        value={qrLink}
                        label={t("settings:scanToConnectToThisComputer")}
                      />
                    ) : (
                      <PairingCode code={invitation.code} />
                    )}
                  </div>
                ) : error ? (
                  <div className="flex flex-col items-center gap-3 text-center">
                    <p role="alert" className="text-ui text-destructive">
                      {error}
                    </p>
                    <Button
                      shape="capsule"
                      variant="subtle"
                      disabled={busy}
                      onClick={() => void newCode()}
                    >
                      {t("settings:sshTryAgain")}
                    </Button>
                  </div>
                ) : busy || !codeRequested ? (
                  <p className="flex items-center gap-2 text-ui text-muted-foreground">
                    <Spinner className="size-4" aria-hidden />
                    {t("settings:creatingACode")}
                  </p>
                ) : (
                  <Button shape="capsule" variant="subtle" onClick={() => void newCode()}>
                    {t("settings:newCode")}
                  </Button>
                )}
                {invitation && !remaining ? (
                  <div className="absolute inset-0 flex flex-col items-center justify-center gap-1.5 text-center">
                    <p className="text-ui font-semibold text-foreground">
                      {used ? t("settings:thisCodeWasUsed") : t("settings:thisCodeExpired")}
                    </p>
                    <p className="mb-2 text-ui-sm text-muted-foreground">
                      {used
                        ? t("settings:createANewCodeToConnectAnotherDevice")
                        : t("settings:createANewCodeToTryAgain")}
                    </p>
                    <Button
                      shape="capsule"
                      size="sm"
                      disabled={busy}
                      onClick={() => void newCode()}
                    >
                      {t("settings:newCode")}
                    </Button>
                  </div>
                ) : null}
              </div>
              {invitation && remaining ? (
                <div className="mt-2 flex items-center justify-between">
                  <span className="flex items-center gap-1.5 text-ui-sm text-muted-foreground tabular-nums">
                    <ClockIcon className="size-3.5" aria-hidden />
                    {t("settings:expiresInTime", { time: remaining })}
                  </span>
                  <span className="flex items-center gap-0.5 text-muted-foreground">
                    <CopyTextButton text={invitation.code} label={t("settings:code")} iconOnly />
                    <Button
                      size="icon-xs"
                      variant="ghost"
                      aria-label={t("settings:newCode")}
                      title={t("settings:newCode")}
                      disabled={busy}
                      onClick={() => void newCode()}
                    >
                      <RefreshCwIcon className="size-3" />
                    </Button>
                  </span>
                </div>
              ) : null}
            </div>
            {invitation && remaining && tab === "phone" ? (
              <p className={HELP_TEXT_CLASS_NAME}>
                <Translation
                  message={
                    qrLink ? "settings:cantScanEnterCodeOnPhone" : "settings:enterCodeOnPhone"
                  }
                  values={{ code: invitation.code }}
                  components={{ code: <span className="font-mono font-medium text-foreground" /> }}
                />
              </p>
            ) : null}
            {invitation && remaining && tab === "computer" ? (
              <>
                <p className={HELP_TEXT_CLASS_NAME}>
                  <Translation
                    message="settings:enterCodeOnOtherComputer"
                    components={{
                      path: <span className="font-medium text-foreground" />,
                      action: <span className="font-medium text-foreground" />,
                    }}
                  />
                </p>
                <div className="space-y-1.5 rounded-[14px] border border-border py-2.5 ps-3.5 pe-2">
                  <p className="text-ui-xs text-muted-foreground">
                    {t("settings:thenCheckFingerprint", { computerNoun })}
                  </p>
                  <RootFingerprint value={invitation.rootFingerprint} className="text-foreground" />
                </div>
              </>
            ) : null}
          </>
        ) : null}

        {error && !(view === "code" && !invitation) ? (
          <p role="alert" className="text-center text-ui text-destructive">
            {error}
          </p>
        ) : null}

        {view === "joined" || view === "empty" || (view === "approval" && !createCode) ? (
          <Button
            shape="capsule"
            variant={view === "approval" ? "subtle" : "default"}
            className="w-full"
            onClick={onClose}
          >
            {t("settings:done")}
          </Button>
        ) : null}
      </DialogPanel>
    </DialogPopup>
  );
}
