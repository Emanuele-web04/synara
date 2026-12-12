// FILE: AppSnapPermissionGuide.tsx
// Purpose: Guided macOS permission setup shared by AppSnap and Computer control — deep-links
//          System Settings and explains granting access to this installed build.
// Layer: Settings UI component

import type { DesktopAppSnapSettingsPane } from "@synara/contracts";
import {
  computerPermissionForPane,
  computerPermissionPaneKey,
} from "@synara/shared/computerGrants";

import { Button } from "~/components/ui/button";
import { Spinner } from "~/components/ui/spinner";
import { useTranslation } from "~/i18n";

export function AppSnapPermissionGuide(props: {
  pane: DesktopAppSnapSettingsPane;
  appDisplayName: string;
  /** macOS the app runs on; the pane was renamed twice and the copy follows it. */
  osVersion?: string | null;
  waiting: boolean;
  onOpenSettings: () => void;
  onRestart: () => void;
}) {
  const { t } = useTranslation();

  const app = props.appDisplayName;
  const permission = computerPermissionForPane(props.pane);
  // Null when the macOS is unknown: the guide then names no page, because no
  // page name is true on every supported version.
  const paneKey = computerPermissionPaneKey(permission, props.osVersion);
  const paneLabel = paneKey ? t(`settings:${paneKey}`) : null;
  const opensPrivacySettings = paneKey === "systemAndAppProtectionOverride";
  const actionClassName = "h-auto min-h-7 max-w-full whitespace-normal py-1 sm:h-auto sm:min-h-6";
  const steps = [
    <Button
      key="open-settings"
      type="button"
      size="xs"
      variant="outline"
      className={actionClassName}
      onClick={props.onOpenSettings}
    >
      {paneLabel && !opensPrivacySettings
        ? t("settings:openSettings", { value0: paneLabel })
        : t("settings:permissionGuideOpenPrivacySettings")}
    </Button>,
    ...(opensPrivacySettings && paneLabel
      ? [t("settings:permissionGuideSelectPane", { value0: paneLabel })]
      : []),
    t("settings:permissionGuideEnableInstalledApp", { app }),
    ...(opensPrivacySettings ? [t("settings:permissionGuideChooseApps", { app })] : []),
    t("settings:permissionGuideCompleteAuthentication"),
  ];

  return (
    <div className="space-y-3 rounded-lg border border-[color:var(--color-border)] bg-[color:var(--color-background)] p-4">
      <ol className="space-y-2.5">
        {steps.map((step, index) => (
          <li
            key={typeof step === "string" ? step : "open-settings"}
            className="flex items-start gap-2.5"
          >
            <span
              aria-hidden
              className="mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full border border-[color:var(--color-border)] text-ui-xs font-medium text-muted-foreground"
            >
              {index + 1}
            </span>
            <span className="min-h-6 min-w-0 text-ui leading-6 text-muted-foreground">{step}</span>
          </li>
        ))}
      </ol>
      <div
        role="status"
        className="flex items-center gap-2 border-t border-[color:var(--color-border)] pt-3"
      >
        {props.waiting ? (
          <>
            <Spinner aria-hidden className="size-3.5" />
            <span className="text-ui-sm text-muted-foreground">
              {t("settings:watchingForTheChangeThisPageUpdatesAutomatically")}
            </span>
          </>
        ) : (
          <span className="text-ui-sm font-medium text-emerald-600">
            {t("settings:permissionGranted2")}
          </span>
        )}
      </div>
      <p className="text-ui-sm text-muted-foreground">
        {t("settings:stillDeniedAfterAnUpdateOrRebuildRemoveThis")}
      </p>
      <Button
        type="button"
        size="xs"
        variant="outline"
        className={actionClassName}
        onClick={props.onRestart}
      >
        {t("settings:restart", { value0: app })}
      </Button>
    </div>
  );
}
