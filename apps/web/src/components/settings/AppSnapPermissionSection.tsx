import {
  type DesktopAppSnapPermission,
  type DesktopAppSnapPermissionKind,
  type DesktopAppSnapSettingsPane,
  type DesktopAppSnapState,
} from "@synara/contracts";
import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { createLatestAppSnapRequestGuard } from "~/appSnap.logic";
import { DisclosureRegion } from "~/components/ui/DisclosureRegion";
import { Button } from "~/components/ui/button";
import { Spinner } from "~/components/ui/spinner";
import { StatusDot } from "~/components/ui/status-chip";
import { toastManager } from "~/components/ui/toast";
import { AppSnapPermissionGuide } from "./AppSnapPermissionGuide";
import { SettingsRow, SettingsSection } from "./SettingsPanelPrimitives";
import { useRefreshOnWindowReturn } from "~/hooks/useRefreshOnWindowReturn";
import { useTranslation } from "~/i18n";
import { settleAfter } from "~/lib/settle";

export interface AppSnapPermissionPaneDescriptor {
  readonly pane: DesktopAppSnapSettingsPane;
  readonly title: string;
  readonly description: string;
}

export const APP_SNAP_PERMISSION_PANES: readonly AppSnapPermissionPaneDescriptor[] = [
  {
    pane: "input-monitoring",
    title: "settings:inputMonitoring",
    description: "settings:letsSynaraNoticeTheDoubleOptionChordWhileAnother",
  },
  {
    pane: "screen-recording",
    title: "settings:screenRecording",
    description: "settings:letsSynaraCaptureAnImageOfTheFrontmostWindow",
  },
];

/** Computer also needs Input Monitoring for Escape and human takeover; this grant does not enable AppSnap's shortcut. */
export const COMPUTER_PERMISSION_PANES: readonly AppSnapPermissionPaneDescriptor[] = [
  {
    pane: "accessibility",
    title: "settings:accessibility",
    description: "settings:letsSynaraMoveThePointerClickAndTypeOn",
  },
  {
    pane: "screen-recording",
    title: "settings:screenRecording",
    description: "settings:letsSynaraCaptureWindowsAndTheDesktopSoThe",
  },
  {
    pane: "input-monitoring",
    title: "settings:inputMonitoring",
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

const PANE_LABELS: Record<DesktopAppSnapSettingsPane, string> = {
  accessibility: "settings:accessibility",
  "input-monitoring": "settings:inputMonitoring",
  "screen-recording": "settings:screenRecording",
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

export function appSnapPanePermission(
  state: DesktopAppSnapState,
  pane: DesktopAppSnapSettingsPane,
): DesktopAppSnapPermission {
  if (pane === "input-monitoring") return state.inputMonitoringPermission;
  if (pane === "accessibility") return state.accessibilityPermission ?? "unknown";
  return state.screenRecordingPermission;
}

/** The desktop's own report of what is allowed, kept current while the page is up. */
export function useAppSnapState(
  active: boolean,
  permissionKinds?: readonly DesktopAppSnapPermissionKind[],
): [DesktopAppSnapState | null, (state: DesktopAppSnapState) => void] {
  const [state, setState] = useState<DesktopAppSnapState | null>(null);
  useRefreshOnWindowReturn(
    () => window.desktopBridge?.appSnap?.getState(permissionKinds).then(setState),
    active,
  );
  useEffect(() => {
    const bridge = window.desktopBridge?.appSnap;
    if (!bridge) return;
    let disposed = false;
    const show = (next: DesktopAppSnapState) => {
      if (!disposed) setState(next);
    };
    const unsubscribe = bridge.onState(show);
    void bridge
      .getState(permissionKinds)
      .then(show)
      .catch(() => undefined);
    return () => {
      disposed = true;
      unsubscribe();
    };
  }, [permissionKinds]);
  return [state, setState];
}

/** Call at panel level: hooks above `if (!active) return null` stay mounted while hidden, when the coach can report a dismissal. */
export function useAppSnapPermissionGuideBridge({
  permissionKinds,
  onStateChange,
  onGuidePaneChange,
}: {
  readonly permissionKinds?: readonly DesktopAppSnapPermissionKind[];
  readonly onStateChange: (state: DesktopAppSnapState) => void;
  readonly onGuidePaneChange: (pane: DesktopAppSnapSettingsPane | null) => void;
}): void {
  const onStateChangeRef = useRef(onStateChange);
  const onGuidePaneChangeRef = useRef(onGuidePaneChange);
  const permissionKindsRef = useRef(permissionKinds);
  useLayoutEffect(() => {
    onStateChangeRef.current = onStateChange;
    onGuidePaneChangeRef.current = onGuidePaneChange;
    permissionKindsRef.current = permissionKinds;
  });

  useEffect(() => {
    const bridge = window.desktopBridge?.appSnap;
    if (!bridge) return;
    let disposed = false;
    const unsubscribe = bridge.onPermissionGuideState((guideState) => {
      if (disposed) return;
      if (guideState === "granted") {
        void bridge
          .getState(permissionKindsRef.current)
          .then((next) => {
            if (!disposed) onStateChangeRef.current(next);
          })
          .catch(() => undefined);
      } else if (guideState === "closed") {
        // The manager only forwards events from the active guide, so a stale "closed" cannot close a newer pane.
        onGuidePaneChangeRef.current(null);
      }
    });
    return () => {
      disposed = true;
      unsubscribe();
    };
  }, []);
}

export function AppSnapPermissionSection({
  panes,
  permissionKinds,
  feature,
  state,
  onStateChange,
  guidePane,
  onGuidePaneChange,
  showRecheck = true,
}: {
  readonly panes: readonly AppSnapPermissionPaneDescriptor[];
  readonly permissionKinds?: readonly DesktopAppSnapPermissionKind[];
  readonly feature: string;
  readonly state: DesktopAppSnapState;
  readonly onStateChange: (state: DesktopAppSnapState) => void;
  readonly guidePane: DesktopAppSnapSettingsPane | null;
  readonly onGuidePaneChange: (pane: DesktopAppSnapSettingsPane | null) => void;
  readonly showRecheck?: boolean;
}) {
  const { t } = useTranslation();

  const [recheckPending, setRecheckPending] = useState(false);
  const [requestGuard] = useState(createLatestAppSnapRequestGuard);
  const onStateChangeRef = useRef(onStateChange);
  useLayoutEffect(() => {
    onStateChangeRef.current = onStateChange;
  });

  // macOS fires no event when a TCC permission changes, so an open guide polls the helper's preflight until the grant shows up.
  useEffect(() => {
    if (!guidePane) return;
    const bridge = window.desktopBridge?.appSnap;
    if (!bridge) return;
    let disposed = false;
    const poll = () => {
      void bridge
        .getState(permissionKinds)
        .then((next) => {
          if (!disposed) onStateChangeRef.current(next);
        })
        .catch(() => undefined);
    };
    poll();
    const interval = setInterval(poll, 2_000);
    return () => {
      disposed = true;
      clearInterval(interval);
    };
  }, [guidePane, permissionKinds]);

  // Only hide what this surface showed, so mounting without a guide cannot close a coach a setup session is driving.
  const shownGuidePaneRef = useRef<DesktopAppSnapSettingsPane | null>(null);
  useEffect(() => {
    const bridge = window.desktopBridge?.appSnap;
    if (!bridge) return;
    if (guidePane) {
      shownGuidePaneRef.current = guidePane;
      void bridge.showPermissionGuide(guidePane).catch(() => undefined);
    } else if (shownGuidePaneRef.current) {
      shownGuidePaneRef.current = null;
      void bridge.hidePermissionGuide?.();
    }
    return () => {
      if (shownGuidePaneRef.current) {
        shownGuidePaneRef.current = null;
        void window.desktopBridge?.appSnap?.hidePermissionGuide?.();
      }
    };
  }, [guidePane]);

  useEffect(() => {
    if (!guidePane) return;
    if (appSnapPanePermission(state, guidePane) !== "granted") return;
    const paneLabel = t(PANE_LABELS[guidePane]);
    onGuidePaneChange(null);
    toastManager.add({
      type: "success",
      title: t("settings:permissionGranted"),
      description: t("settings:isReadyFor", { value0: paneLabel, value1: feature }),
    });
  }, [guidePane, state, feature, onGuidePaneChange, t]);

  async function recheckPermissions() {
    const bridge = window.desktopBridge?.appSnap;
    if (!bridge || recheckPending) return;
    const requestId = requestGuard.begin();
    setRecheckPending(true);
    await settleAfter(
      async () => {
        try {
          // getState runs only the helper's preflight, so a recheck re-reads TCC without raising macOS permission prompts again.
          const next = await bridge.getState(permissionKinds);
          if (!requestGuard.isCurrent(requestId)) return;
          onStateChangeRef.current(next);
          if (next.status === "permission-required") {
            toastManager.add({
              type: "info",
              title: t("settings:permissionsUnchanged"),
              description: t("settings:useGrantNextToAPermissionToWalkThrough"),
            });
          }
        } catch (error) {
          if (!requestGuard.isCurrent(requestId)) return;
          toastManager.add({
            type: "error",
            title: t("settings:couldNotCheckPermissions"),
            description:
              error instanceof Error ? error.message : t("settings:permissionCheckFailed"),
          });
        }
      },
      () => {
        if (requestGuard.isCurrent(requestId)) setRecheckPending(false);
      },
    );
  }

  return (
    <SettingsSection title="settings:macOSPermissions">
      {panes.map(({ pane, title, description }) => {
        const permission = appSnapPanePermission(state, pane);
        const guideOpen = guidePane === pane;
        return (
          <SettingsRow
            key={pane}
            title={t(title)}
            description={t(description)}
            control={
              <div className="flex items-center gap-2">
                <AppSnapPermissionBadge permission={permission} />
                {permission !== "granted" ? (
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    onClick={() => {
                      const nextPane = guideOpen ? null : pane;
                      onGuidePaneChange(nextPane);
                      if (nextPane) {
                        void window.desktopBridge?.appSnap
                          ?.openPermissionSettings(pane)
                          .catch(() => undefined);
                      }
                    }}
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
                  waiting={permission !== "granted"}
                  onOpenSettings={() => {
                    void window.desktopBridge?.appSnap
                      ?.openPermissionSettings(pane)
                      .catch(() => undefined);
                  }}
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
