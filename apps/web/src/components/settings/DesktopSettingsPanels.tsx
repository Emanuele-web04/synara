import { readExecutionContext } from "~/lib/hosts/executionContext";
import { REMOTE_NATIVE_UNAVAILABLE } from "@synara/shared/remoteCapabilities";

import {
  type DesktopAppSnapSettingsPane,
  type DesktopAppSnapState,
  type ResolvedKeybindingsConfig,
} from "@synara/contracts";
import { appSnapShortcutLabels } from "@synara/shared/appSnapShortcut";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useId, useRef, useState } from "react";

import type { AppSettingsBinding } from "~/appSettings";
import { createLatestAppSnapRequestGuard } from "~/appSnap.logic";
import { useDesktopNotchIsland, useNotchIslandAltoAccess } from "~/hooks/useDesktopNotchIsland";
import { useRefreshOnWindowReturn } from "~/hooks/useRefreshOnWindowReturn";
import { playAppSnapCaptureSound } from "~/lib/appSnapSound";
import { CentralIcon } from "~/lib/central-icons";
import { cn } from "~/lib/utils";
import { isElectron } from "~/env";
import {
  buildNotificationSettingsSupportText,
  readBrowserNotificationPermissionState,
  requestBrowserNotificationPermission,
} from "~/notifications/taskCompletion";
import {
  SETTINGS_CARD_ROW_DESCRIPTION_CLASS_NAME,
  SETTINGS_CARD_ROW_TITLE_CLASS_NAME,
} from "~/settingsPanelStyles";
import {
  APP_SNAP_PERMISSION_PANES,
  AppSnapPermissionSection,
  useAppSnapPermissionGuideBridge,
} from "./AppSnapPermissionSection";
import { AppSnapShortcutControl } from "./AppSnapShortcutControl";
import { QuickChatPrivateAppsRow } from "./QuickChatPrivateAppsRow";
import { SettingResetButton } from "./SettingControls";
import { SettingsCard, SettingsRow, SettingsSection } from "./SettingsPanelPrimitives";
import { Button } from "~/components/ui/button";
import { Switch } from "~/components/ui/switch";
import { toastManager } from "~/components/ui/toast";
import { serverConfigQueryOptions } from "~/lib/serverReactQuery";
import { useTranslation, t } from "~/i18n";

function appSnapStatusText(state: DesktopAppSnapState | null): string {
  if (!state) return t("settings:availableInTheSynaraDesktopApp");
  if (!state.supported) return state.message ?? t("settings:availableOnMacOSOnly");
  if (state.status === "ready") {
    const shortcut = state.shortcut;
    const label = shortcut
      ? appSnapShortcutLabels(shortcut).join(" + ")
      : t("settings:theShortcut");
    return t("settings:listeningPressToSnap", { value0: label });
  }
  if (state.status === "disabled") return t("automation:traitsPicker_off");
  if (state.status === "starting") return t("settings:startingTheCaptureListener");
  return state.message ?? t("settings:permissionSetupRequired");
}

const EMPTY_KEYBINDINGS: ResolvedKeybindingsConfig = [];

export function NotificationsSettingsPanel({
  settings,
  defaults,
  updateSettings,
  active,
}: AppSettingsBinding & { readonly active: boolean }) {
  const { t } = useTranslation();
  const notchIsland = useDesktopNotchIsland();
  const notchIslandAlto = useNotchIslandAltoAccess(active && notchIsland.state?.supported === true);
  const navigate = useNavigate();

  const [browserNotificationPermission, setBrowserNotificationPermission] = useState(
    readBrowserNotificationPermissionState,
  );

  function setNotchIslandEnabled(enabled: boolean) {
    void notchIsland
      .setEnabled(enabled)
      .catch(() =>
        toastManager.add({ type: "error", title: t("settings:couldNotUpdateNotchIsland") }),
      );
  }

  useEffect(() => {
    const timeoutId = window.setTimeout(() => {
      setBrowserNotificationPermission(readBrowserNotificationPermissionState());
    }, 0);
    return () => window.clearTimeout(timeoutId);
  }, []);

  async function setSystemNotificationsEnabled(nextEnabled: boolean) {
    if (!nextEnabled) {
      updateSettings({ enableSystemTaskCompletionNotifications: false });
      return;
    }

    if (isElectron) {
      updateSettings({ enableSystemTaskCompletionNotifications: true });
      return;
    }

    const permission = await requestBrowserNotificationPermission();
    setBrowserNotificationPermission(permission);

    if (permission === "granted") {
      updateSettings({ enableSystemTaskCompletionNotifications: true });
      return;
    }

    updateSettings({ enableSystemTaskCompletionNotifications: false });
    toastManager.add({
      type: permission === "denied" ? "warning" : "error",
      title: t("settings:desktopNotificationsUnavailable"),
      description: buildNotificationSettingsSupportText(permission),
    });
  }

  async function sendTestNotification() {
    const title = t("settings:activityNotification");
    const body = "Notification test for chats and terminal agents.";

    if (window.desktopBridge) {
      const shown = await window.desktopBridge.notifications.show({ title, body, silent: false });
      toastManager.add({
        type: shown ? "success" : "warning",
        title: shown
          ? t("settings:testNotificationSent")
          : t("settings:notifications_notificationsUnavailable"),
        description: shown
          ? t("settings:yourOperatingSystemShouldShowTheNotification")
          : t("settings:desktopNotificationsAreNotSupportedOnThisDevice"),
      });
      return;
    }

    const permission = await requestBrowserNotificationPermission();
    setBrowserNotificationPermission(permission);
    if (permission !== "granted") {
      toastManager.add({
        type: permission === "denied" ? "warning" : "error",
        title: t("settings:desktopNotificationsUnavailable"),
        description: buildNotificationSettingsSupportText(permission),
      });
      return;
    }

    const notification = new Notification(title, { body, tag: "synara:test-notification" });
    notification.addEventListener("click", () => {
      window.focus();
    });
    toastManager.add({
      type: "success",
      title: t("settings:testNotificationSent"),
      description: t("settings:yourBrowserShouldShowTheNotification"),
    });
  }

  if (!active) return null;

  return (
    <div className="space-y-6">
      <SettingsSection title="settings:notifications_activityAlerts">
        <SettingsRow
          id="setting-activity-toasts"
          title="settings:changed_activityToasts"
          description="settings:showAnInAppToastWhenAChatOr"
          resetAction={
            settings.enableTaskCompletionToasts !== defaults.enableTaskCompletionToasts ? (
              <SettingResetButton
                label={t("settings:activityToasts")}
                onClick={() =>
                  updateSettings({
                    enableTaskCompletionToasts: defaults.enableTaskCompletionToasts,
                  })
                }
              />
            ) : null
          }
          control={
            <Switch
              checked={settings.enableTaskCompletionToasts}
              onCheckedChange={(checked) =>
                updateSettings({ enableTaskCompletionToasts: Boolean(checked) })
              }
              aria-label={t("settings:activityToastNotifications")}
            />
          }
        />

        <SettingsRow
          id="setting-desktop-notifications"
          title="settings:changed_desktopNotifications"
          description="settings:showAnOSNotificationWhenAChatOrManaged"
          status={buildNotificationSettingsSupportText(browserNotificationPermission)}
          resetAction={
            settings.enableSystemTaskCompletionNotifications !==
            defaults.enableSystemTaskCompletionNotifications ? (
              <SettingResetButton
                label={t("settings:desktopNotifications")}
                onClick={() =>
                  updateSettings({
                    enableSystemTaskCompletionNotifications:
                      defaults.enableSystemTaskCompletionNotifications,
                  })
                }
              />
            ) : null
          }
          control={
            <div className="flex w-full items-center gap-2 sm:w-auto sm:justify-end">
              <Button size="xs" variant="outline" onClick={() => void sendTestNotification()}>
                {t("workspace:test")}
              </Button>
              <Switch
                checked={settings.enableSystemTaskCompletionNotifications}
                onCheckedChange={(checked) => {
                  void setSystemNotificationsEnabled(Boolean(checked));
                }}
                aria-label={t("settings:desktopActivityNotifications")}
              />
            </div>
          }
        />

        <SettingsRow
          id="setting-wait-for-subagents"
          title="settings:waitForSubagents"
          description="settings:alertOnceTheAgentAndAllOfItsBackground"
          resetAction={
            settings.notifyAfterSubagentsFinish !== defaults.notifyAfterSubagentsFinish ? (
              <SettingResetButton
                label={t("settings:waitForSubagents2")}
                onClick={() =>
                  updateSettings({
                    notifyAfterSubagentsFinish: defaults.notifyAfterSubagentsFinish,
                  })
                }
              />
            ) : null
          }
          control={
            <Switch
              checked={settings.notifyAfterSubagentsFinish}
              onCheckedChange={(checked) =>
                updateSettings({ notifyAfterSubagentsFinish: Boolean(checked) })
              }
              aria-label={t("settings:waitForSubagentsBeforeAlerting")}
            />
          }
        />

        {notchIsland.state?.supported && notchIslandAlto === false ? (
          <SettingsRow
            id="setting-notch-island"
            title="settings:notchIsland"
            description="settings:notchIslandAltoDescription"
            control={
              <Button
                size="xs"
                shape="capsule"
                variant="subtle"
                onClick={() => void navigate({ to: "/settings", search: { section: "profile" } })}
              >
                {t("settings:viewAltoPlans")}
              </Button>
            }
          />
        ) : notchIsland.state?.supported ? (
          <SettingsRow
            id="setting-notch-island"
            title="settings:notchIsland"
            description="settings:notchIslandDescription"
            resetAction={
              notchIsland.state.enabled ? null : (
                <SettingResetButton
                  label={t("settings:notchIsland")}
                  onClick={() => setNotchIslandEnabled(true)}
                />
              )
            }
            control={
              <Switch
                checked={notchIsland.state.enabled}
                onCheckedChange={(checked) => setNotchIslandEnabled(Boolean(checked))}
                aria-label={t("settings:notchIsland")}
              />
            }
          />
        ) : null}
      </SettingsSection>
    </div>
  );
}

export function AppSnapSettingsPanel(props: AppSettingsBinding & { readonly active: boolean }) {
  return readExecutionContext()?.remote ? (
    props.active ? (
      <p className="text-ui text-muted-foreground">
        {REMOTE_NATIVE_UNAVAILABLE} {t("settings:returnToThisComputerForPermissions")}
      </p>
    ) : null
  ) : (
    <LocalAppSnapSettingsPanel {...props} />
  );
}

function LocalAppSnapSettingsPanel({
  settings,
  defaults,
  updateSettings,
  active,
}: AppSettingsBinding & { readonly active: boolean }) {
  const { t } = useTranslation();

  const [appSnapState, setAppSnapState] = useState<DesktopAppSnapState | null>(null);
  const [openGuidePane, setOpenGuidePane] = useState<DesktopAppSnapSettingsPane | null>(null);
  const [appSnapRequestGuard] = useState(createLatestAppSnapRequestGuard);
  const serverConfigQuery = useQuery({ ...serverConfigQueryOptions(), enabled: active });
  const keybindings = serverConfigQuery.data?.keybindings ?? EMPTY_KEYBINDINGS;

  useRefreshOnWindowReturn(() => window.desktopBridge?.appSnap?.getState(), active);

  // Panel-level because hooks above the `!active` return stay mounted while hidden, so a dismissed coach still clears the pane.
  useAppSnapPermissionGuideBridge({
    onStateChange: setAppSnapState,
    onGuidePaneChange: setOpenGuidePane,
  });

  useEffect(() => {
    const bridge = window.desktopBridge?.appSnap;
    if (!bridge) return;
    let disposed = false;
    const unsubscribe = bridge.onState((state) => {
      if (!disposed) setAppSnapState(state);
    });
    void bridge
      .getState()
      .then((state) => {
        if (!disposed) setAppSnapState(state);
      })
      .catch(() => undefined);
    return () => {
      disposed = true;
      unsubscribe();
    };
  }, []);

  async function setAppSnapEnabled(nextEnabled: boolean) {
    const requestGuard = appSnapRequestGuard;
    const requestId = requestGuard.begin();
    const bridge = window.desktopBridge?.appSnap;
    if (!bridge) {
      toastManager.add({
        type: "warning",
        title: t("settings:appSnapUnavailable"),
        description: t("settings:appSnapRequiresTheSynaraDesktopAppOnMacOS"),
      });
      return;
    }

    try {
      if (nextEnabled) {
        const permissionState = await bridge.requestPermissions();
        if (!requestGuard.isCurrent(requestId)) return;
        setAppSnapState(permissionState);
      }
      if (!requestGuard.isCurrent(requestId)) return;
      updateSettings({ enableAppSnap: nextEnabled });
      const state = await bridge.setEnabled(nextEnabled);
      if (!requestGuard.isCurrent(requestId)) return;
      setAppSnapState(state);
      if (nextEnabled && state.status === "permission-required") {
        if (state.inputMonitoringPermission !== "granted") {
          setOpenGuidePane("input-monitoring");
        } else if (state.screenRecordingPermission !== "granted") {
          setOpenGuidePane("screen-recording");
        }
      } else if (nextEnabled && state.status === "error") {
        toastManager.add({
          type: "warning",
          title: t("settings:finishAppSnapSetup"),
          description: state.message ?? t("settings:allowTheRequiredMacOSPermissionsThenTryAgain"),
        });
      }
    } catch (error) {
      if (!requestGuard.isCurrent(requestId)) return;
      updateSettings({ enableAppSnap: false });
      toastManager.add({
        type: "error",
        title: t("settings:appSnapSetupFailed"),
        description:
          error instanceof Error ? error.message : t("settings:couldNotConfigureAppSnap"),
      });
    }
  }

  const supported = appSnapState?.supported === true;
  const enabled = supported && settings.enableAppSnap;

  if (!active) return null;

  return (
    <div className="space-y-6">
      <SettingsCard divided={false} className="flex items-start gap-3 px-4 py-3.5">
        <span className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg border border-[color:var(--color-border)] text-muted-foreground">
          <CentralIcon name="screen-capture" className="size-4" />
        </span>
        <div className="min-w-0 space-y-1">
          <p className={SETTINGS_CARD_ROW_TITLE_CLASS_NAME}>
            {t("settings:takeAnAppSnapToShowYourAgentAnotherApp")}
          </p>
          <p className={SETTINGS_CARD_ROW_DESCRIPTION_CLASS_NAME}>
            {t("settings:pressYourTwoKeyShortcutWhileAnyAppIs")}
          </p>
          {!supported ? (
            <p className={cn(SETTINGS_CARD_ROW_DESCRIPTION_CLASS_NAME, "pt-0.5")}>
              {appSnapState
                ? (appSnapState.message ?? t("settings:appSnapIsAvailableOnlyInTheMacOSDesktopApp"))
                : t("settings:appSnapRequiresTheSynaraDesktopAppOnMacOS")}
            </p>
          ) : null}
        </div>
      </SettingsCard>

      <SettingsSection title="settings:capture">
        <SettingsRow
          id="setting-enable-appsnap"
          title="settings:enableAppSnap"
          description="settings:runTheCaptureListenerInTheBackgroundWhileSynara"
          status={appSnapStatusText(appSnapState)}
          resetAction={
            settings.enableAppSnap !== defaults.enableAppSnap ? (
              <SettingResetButton
                label={t("settings:appSnap")}
                onClick={() => void setAppSnapEnabled(defaults.enableAppSnap)}
              />
            ) : null
          }
          control={
            <Switch
              checked={enabled}
              disabled={!supported}
              onCheckedChange={(checked) => void setAppSnapEnabled(Boolean(checked))}
              aria-label={t("settings:enableAppSnap")}
            />
          }
        />

        <SettingsRow
          id="setting-shortcut"
          title="settings:shortcut"
          description="settings:chooseExactlyTwoKeysOneModifierAndOneOther"
          control={
            <AppSnapShortcutControl
              key={
                settings.appSnapShortcut.kind === "both-option-keys"
                  ? settings.appSnapShortcut.kind
                  : `${settings.appSnapShortcut.modifier}:${settings.appSnapShortcut.key}`
              }
              shortcut={settings.appSnapShortcut}
              enabled={enabled}
              reserved={enabled && appSnapState?.status === "ready"}
              keybindings={keybindings}
              onSaved={(shortcut, state) => {
                updateSettings({ appSnapShortcut: shortcut });
                setAppSnapState(state);
              }}
            />
          }
        />

        <SettingsRow
          id="setting-destination"
          title="git:destination"
          description="settings:snapsJoinTheTaskYouInteractedWithInThe2"
          control={
            <span className="text-ui leading-snug font-medium text-muted-foreground">
              {t("settings:automatic")}
            </span>
          }
        />

        <SettingsRow
          id="setting-capture-sound"
          title="settings:captureSound"
          description="settings:playAShortShutterCueWhenAWindowIs"
          resetAction={
            settings.appSnapPlaySound !== defaults.appSnapPlaySound ? (
              <SettingResetButton
                label={t("settings:captureSound2")}
                onClick={() => updateSettings({ appSnapPlaySound: defaults.appSnapPlaySound })}
              />
            ) : null
          }
          control={
            <div className="flex w-full items-center gap-2 sm:w-auto sm:justify-end">
              <Button size="xs" variant="outline" onClick={() => void playAppSnapCaptureSound()}>
                {t("workspace:settings_gitToastPreview")}
              </Button>
              <Switch
                checked={settings.appSnapPlaySound}
                onCheckedChange={(checked) =>
                  updateSettings({ appSnapPlaySound: Boolean(checked) })
                }
                aria-label={t("settings:playASoundWhenAnAppSnapIsCaptured")}
              />
            </div>
          }
        />

        <SettingsRow
          id="setting-quick-chat-pointing"
          title="settings:quickChatPointing"
          description="settings:quickChatPointingDescription"
          control={
            <Switch
              checked={supported && settings.quickChatPointing}
              disabled={!supported}
              onCheckedChange={(checked) => {
                updateSettings({ quickChatPointing: Boolean(checked) });
                if (checked) {
                  void window.desktopBridge?.appSnap
                    ?.startPermissionSetup(["accessibility", "screenRecording"])
                    .then(setAppSnapState)
                    .catch(() => undefined);
                }
              }}
              aria-label={t("settings:quickChatPointing")}
            />
          }
        />
        {supported && settings.quickChatPointing ? <QuickChatPrivateAppsRow /> : null}
      </SettingsSection>

      {supported && appSnapState ? (
        <AppSnapPermissionSection
          panes={APP_SNAP_PERMISSION_PANES}
          feature="AppSnap"
          state={appSnapState}
          onStateChange={setAppSnapState}
          guidePane={openGuidePane}
          onGuidePaneChange={setOpenGuidePane}
        />
      ) : null}
    </div>
  );
}
