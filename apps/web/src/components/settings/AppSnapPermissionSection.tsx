// FILE: AppSnapPermissionSection.tsx
// Purpose: The single guided macOS permission checklist — per-pane Grant buttons that deep-link
//          System Settings, run the floating GrantCoach, and follow native state changes. Shared
//          by AppSnap (Input Monitoring + Screen Recording) and Computer control
//          (Accessibility + Screen Recording + Input Monitoring).
// Layer: Settings UI component

import {
  type DesktopAppSnapPermission,
  type DesktopAppSnapSettingsPane,
  type DesktopAppSnapState,
} from "@synara/contracts";
import {
  computerPermissionForPane,
  computerPermissionGrantMessageKey,
  computerPermissionPaneMessageKey,
} from "@synara/shared/computerGrants";
import { useEffect, useEffectEvent, useState } from "react";

import { DisclosureRegion } from "~/components/ui/DisclosureRegion";
import { Button } from "~/components/ui/button";
import { Spinner } from "~/components/ui/spinner";
import { StatusDot } from "~/components/ui/status-chip";
import { toastManager } from "~/components/ui/toast";
import { AppSnapPermissionGuide } from "./AppSnapPermissionGuide";
import { SettingsRow, SettingsSection } from "./SettingsPanelPrimitives";
import { useTranslation } from "~/i18n";
import { settleAttempt } from "~/lib/settle";

export interface AppSnapPermissionPaneDescriptor {
  readonly pane: DesktopAppSnapSettingsPane;
  readonly description: string;
}

/** The AppSnap panel's rows: the legacy pair the feature itself needs. */
export const APP_SNAP_PERMISSION_PANES: readonly AppSnapPermissionPaneDescriptor[] = [
  {
    pane: "input-monitoring",
    description: "settings:letsSynaraNoticeTheDoubleOptionChordWhileAnother",
  },
  {
    pane: "screen-recording",
    description: "settings:letsSynaraCaptureAnImageOfTheFrontmostWindow",
  },
];

/**
 * Computer also needs Input Monitoring for Escape and human takeover. This
 * grant does not enable AppSnap's shortcut. The matching kind list lives in
 * `@synara/shared/computerGrants`.
 */
export const COMPUTER_PERMISSION_PANES: readonly AppSnapPermissionPaneDescriptor[] = [
  {
    pane: "accessibility",
    description: "settings:letsSynaraMoveThePointerClickAndTypeOn",
  },
  {
    pane: "screen-recording",
    description: "settings:letsSynaraCaptureWindowsAndTheDesktopSoThe",
  },
  {
    pane: "input-monitoring",
    description: "settings:letsSynaraDetectEscapeAndPauseWhenYouTake",
  },
];

const PERMISSION_LABELS: Record<DesktopAppSnapPermission, string> = {
  granted: "settings:granted",
  denied: "settings:denied",
  "not-determined": "settings:notRequestedYet",
  restricted: "settings:restricted",
  unknown: "common:common_unknown",
};

function AppSnapPermissionBadge({ permission }: { permission: DesktopAppSnapPermission }) {
  const { t } = useTranslation();
  return (
    <span className="inline-flex items-center gap-1.5 text-ui-xs font-medium text-muted-foreground">
      <StatusDot
        aria-hidden
        className={
          permission === "granted"
            ? "bg-emerald-500"
            : permission === "denied" || permission === "restricted"
              ? "bg-red-500"
              : "bg-[color:var(--color-border)]"
        }
      />
      {t(PERMISSION_LABELS[permission])}
    </span>
  );
}

function appSnapPanePermission(
  state: DesktopAppSnapState,
  pane: DesktopAppSnapSettingsPane,
): DesktopAppSnapPermission {
  if (pane === "input-monitoring") return state.inputMonitoringPermission;
  if (pane === "accessibility") return state.accessibilityPermission ?? "unknown";
  return state.screenRecordingPermission;
}

// Native checks publish grants through onState. Only dismissal needs a separate event.
export function useAppSnapPermissionGuide(active: boolean) {
  const [pane, setPane] = useState<DesktopAppSnapSettingsPane | null>(null);
  useEffect(() => {
    if (!active && pane) setPane(null);
  }, [active, pane]);
  useEffect(() => {
    return window.desktopBridge?.appSnap?.onPermissionGuideState((state) => {
      if (state === "closed") setPane(null);
    });
  }, []);
  return [pane, setPane] as const;
}

export function AppSnapPermissionSection({
  panes,
  feature,
  state,
  guidePane,
  onGuidePaneChange,
  showRecheck = true,
}: {
  readonly panes: readonly AppSnapPermissionPaneDescriptor[];
  /** Feature name used in the granted toast, e.g. "AppSnap" or "Computer control". */
  readonly feature: string;
  readonly state: DesktopAppSnapState;
  readonly guidePane: DesktopAppSnapSettingsPane | null;
  readonly onGuidePaneChange: (pane: DesktopAppSnapSettingsPane | null) => void;
  /**
   * Whether to render the Recheck footer row. A surface that already owns a
   * status action (the Computer panel's Set up) passes false so the same check
   * does not appear twice.
   */
  readonly showRecheck?: boolean;
}) {
  const { t } = useTranslation();

  const osVersion = globalThis.window?.desktopBridge?.systemVersion;
  const [recheckPending, setRecheckPending] = useState(false);
  const openGuideSettings = useEffectEvent(openSettings);

  // Only close the coach this section opened. Setup can also own a separate session.
  useEffect(() => {
    const bridge = window.desktopBridge?.appSnap;
    if (!bridge || !guidePane) return;
    void openGuideSettings(guidePane);
    void bridge.showPermissionGuide(guidePane).catch(() => undefined);
    return () => {
      void bridge.hidePermissionGuide?.()?.catch(() => undefined);
    };
  }, [guidePane]);

  useEffect(() => {
    if (!guidePane) return;
    if (appSnapPanePermission(state, guidePane) !== "granted") return;
    onGuidePaneChange(null);
    toastManager.add({
      type: "success",
      title: t("settings:permissionGranted"),
      description: t("settings:isReadyFor", {
        value0: t(computerPermissionGrantMessageKey(guidePane, osVersion)),
        value1: feature,
      }),
    });
  }, [guidePane, state, feature, onGuidePaneChange, t, osVersion]);

  async function openSettings(pane: DesktopAppSnapSettingsPane) {
    const opened = await window.desktopBridge?.appSnap
      ?.openPermissionSettings(pane)
      .catch(() => false);
    if (!opened) {
      toastManager.add({ type: "error", title: t("settings:permissionSettingsOpenFailed") });
    }
  }

  async function recheckPermissions() {
    const bridge = window.desktopBridge?.appSnap;
    if (!bridge || recheckPending) return;
    setRecheckPending(true);
    // The parent already receives native changes through onState. Replaying
    // this reply could undo a grant that arrived while the request was pending.
    const failure = await settleAttempt(
      async () => {
        const next = await bridge.getState();
        return next.status === "error"
          ? (next.message ?? t("settings:permissionCheckFailed"))
          : null;
      },
      (error) => (error instanceof Error ? error.message : t("settings:permissionCheckFailed")),
      () => setRecheckPending(false),
    );
    if (failure)
      toastManager.add({
        type: "error",
        title: t("settings:couldNotCheckPermissions"),
        description: failure,
      });
  }

  return (
    <SettingsSection title="settings:macOSPermissions">
      {panes.map(({ pane, description }) => {
        const permission = appSnapPanePermission(state, pane);
        const guideOpen = guidePane === pane;
        const title = t(
          computerPermissionPaneMessageKey(computerPermissionForPane(pane), osVersion) ??
            computerPermissionGrantMessageKey(pane, osVersion),
        );
        return (
          <SettingsRow
            key={pane}
            title={title}
            description={t(description)}
            control={
              <div className="flex items-center gap-2">
                <AppSnapPermissionBadge permission={permission} />
                {permission !== "granted" ? (
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    aria-expanded={guideOpen}
                    aria-description={title}
                    onClick={() => onGuidePaneChange(guideOpen ? null : pane)}
                  >
                    {guideOpen ? t("settings:hideSteps") : t("settings:grant")}
                  </Button>
                ) : null}
              </div>
            }
          >
            <DisclosureRegion open={guideOpen}>
              <div className="pt-3">
                <AppSnapPermissionGuide
                  pane={pane}
                  appDisplayName={state.appDisplayName}
                  osVersion={osVersion ?? null}
                  waiting={permission !== "granted"}
                  onOpenSettings={() => void openSettings(pane)}
                  onRestart={() => {
                    void window.desktopBridge?.appSnap?.restartApp();
                  }}
                />
              </div>
            </DisclosureRegion>
          </SettingsRow>
        );
      })}
      {showRecheck ? (
        <SettingsRow
          id="setting-permission-status"
          title="settings:permissionStatus"
          description="settings:grantEachPermissionWithTheStepsAboveIfYou"
          control={
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={recheckPending}
              onClick={() => void recheckPermissions()}
            >
              {recheckPending ? (
                <>
                  <Spinner className="size-3" />
                  {t("settings:rechecking")}
                </>
              ) : (
                t("settings:recheckPermissions")
              )}
            </Button>
          }
        />
      ) : null}
    </SettingsSection>
  );
}
