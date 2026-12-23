import { useCallback, useId, useState } from "react";

import { SidebarHeaderNavigationControls } from "~/components/SidebarHeaderNavigationControls";
import { ShortCodeField } from "~/components/hosts/ShortCodeField";
import { Button } from "~/components/ui/button";
import { SidebarInset } from "~/components/ui/sidebar";
import { useAccount } from "~/hooks/useAccount";
import { accountErrorMessage } from "~/lib/accountLogic";
import { ensureHostsApi } from "~/lib/hosts/api";
import { DEVICE_USER_CODE_LENGTH, isCompleteDeviceUserCode } from "~/lib/hosts/enrollment";
import {
  useDesktopTopBarTrafficLightGutterClassName,
  useDesktopTopBarWindowControlsGutterClassName,
} from "~/hooks/useDesktopTopBarGutter";
import { cn } from "~/lib/utils";
import { SETTINGS_CARD_CLASS_NAME } from "~/settingsPanelStyles";
import { t } from "~/i18n";

type ApprovalState =
  | { readonly status: "idle" }
  | { readonly status: "submitting" }
  | { readonly status: "approved" }
  | { readonly status: "failed"; readonly message: string };

export function DeviceCodeField({
  value,
  disabled,
  onValueChange,
  onSubmit,
  describedBy,
}: {
  value: string;
  disabled: boolean;
  onValueChange: (normalized: string) => void;
  onSubmit: () => void;
  describedBy?: string;
}) {
  return (
    <ShortCodeField
      label={t("workspace:deviceCode")}
      value={value}
      codeLength={DEVICE_USER_CODE_LENGTH}
      groupSize={4}
      placeholder={t("workspace:abcdEfgh")}
      disabled={disabled}
      {...(describedBy ? { describedBy } : {})}
      onValueChange={onValueChange}
      onSubmit={onSubmit}
    />
  );
}

export function DeviceLinkApproval() {
  const account = useAccount();
  const [code, setCode] = useState("");
  const [state, setState] = useState<ApprovalState>({ status: "idle" });
  const statusId = useId();
  const trafficLightGutter = useDesktopTopBarTrafficLightGutterClassName();
  const windowControlsGutter = useDesktopTopBarWindowControlsGutterClassName();

  const submit = useCallback(async () => {
    if (!isCompleteDeviceUserCode(code)) return;
    setState({ status: "submitting" });
    try {
      const hosts = ensureHostsApi();
      await hosts.approveDeviceLink({ userCode: code });
      setState({ status: "approved" });
      setCode("");
    } catch (cause) {
      setState({
        status: "failed",
        message: accountErrorMessage(cause, "That code could not be approved."),
      });
    }
  }, [code]);

  const signedIn = account.me !== null;
  const submitting = state.status === "submitting";
  const canSubmit = signedIn && isCompleteDeviceUserCode(code) && !submitting;

  return (
    <SidebarInset className="isolate h-dvh min-h-0 overflow-hidden">
      <div className="flex h-full flex-col">
        <div
          className={cn(
            "drag-region flex shrink-0 items-center gap-3 border-b border-border px-4 sm:px-6",
            trafficLightGutter,
            windowControlsGutter,
          )}
        >
          <SidebarHeaderNavigationControls />
          <span className="text-ui-lg font-medium text-foreground">
            {t("workspace:linkAMachine")}
          </span>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-8 sm:px-6">
          <div className="mx-auto w-full max-w-lg space-y-4">
            <div className="space-y-1">
              <h1 className="font-display text-ui-lg text-foreground">
                {t("workspace:approveADeviceCode")}
              </h1>
              <p className="text-ui text-muted-foreground">
                {t("workspace:aMachineWithoutABrowserPrintsAShort")}
              </p>
            </div>

            <div className={cn(SETTINGS_CARD_CLASS_NAME, "space-y-4 p-4")}>
              {signedIn ? null : (
                <p className="text-ui text-muted-foreground" role="status">
                  {t("workspace:signInToApproveADeviceCode")}
                </p>
              )}
              <DeviceCodeField
                value={code}
                disabled={!signedIn || submitting}
                describedBy={statusId}
                onValueChange={(next) => {
                  setCode(next);
                  if (state.status !== "idle") setState({ status: "idle" });
                }}
                onSubmit={() => void submit()}
              />

              <div className="flex items-center gap-3">
                <Button size="sm" disabled={!canSubmit} onClick={() => void submit()}>
                  {submitting ? t("workspace:approving") : t("workspace:approve")}
                </Button>
                <span
                  id={statusId}
                  role="status"
                  aria-live="polite"
                  className={cn(
                    "text-ui-sm",
                    state.status === "failed" ? "text-destructive" : "text-muted-foreground",
                  )}
                >
                  {state.status === "approved"
                    ? t("workspace:approvedTheMachineWillFinishLinkingOnIts")
                    : state.status === "failed"
                      ? state.message
                      : isCompleteDeviceUserCode(code)
                        ? t("workspace:readyToApprove")
                        : t("workspace:enterAllCountCharacters", {
                            count: DEVICE_USER_CODE_LENGTH,
                          })}
                </span>
              </div>
            </div>
          </div>
        </div>
      </div>
    </SidebarInset>
  );
}
