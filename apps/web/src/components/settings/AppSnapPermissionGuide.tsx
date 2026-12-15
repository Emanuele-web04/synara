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
  const paneKey = computerPermissionPaneKey(permission, props.osVersion);
  const paneLabel = paneKey ? t(`settings:${paneKey}`) : null;
  const opensPrivacySettings = paneKey === "systemAndAppProtectionOverride";
  const controlPane = computerPermissionPaneKey("accessibility", props.osVersion);
  const canDrag = controlPane === "accessibility" || controlPane === "deviceControlAndDataAccess";
  const steps = [
    ...(opensPrivacySettings
      ? [t("settings:permissionGuideSelectPane", { value0: paneLabel })]
      : []),
    t(canDrag ? "settings:permissionGuideDragApp" : "settings:permissionGuideEnableInstalledApp", {
      app,
    }),
    ...(opensPrivacySettings ? [t("settings:permissionGuideChooseApps", { app })] : []),
    t("settings:permissionGuideCompleteAuthentication", { app }),
  ];

  return (
    <div className="space-y-3 text-ui">
      <Button
        type="button"
        size="sm"
        variant="outline"
        className="h-auto max-w-full whitespace-normal py-1.5"
        onClick={props.onOpenSettings}
      >
        {paneLabel && !opensPrivacySettings
          ? t("settings:openSettings", { value0: paneLabel })
          : t("settings:permissionGuideOpenPrivacySettings")}
      </Button>
      <ol className="list-decimal space-y-2 pl-5 leading-relaxed marker:text-muted-foreground">
        {steps.map((step) => (
          <li key={step} className="pl-1">
            {step}
          </li>
        ))}
      </ol>
      <div role="status" className="flex items-center gap-2 text-ui-sm text-muted-foreground">
        {props.waiting && <Spinner aria-hidden className="size-3.5 shrink-0" />}
        {props.waiting
          ? t("settings:watchingForTheChangeThisPageUpdatesAutomatically")
          : t("settings:permissionGranted2")}
      </div>
      <div className="flex flex-wrap items-center gap-2 border-t pt-3 text-ui-sm text-muted-foreground">
        <p className="min-w-0 flex-[1_1_16rem]">
          {t("settings:stillDeniedAfterAnUpdateOrRebuildRemoveThis")}
        </p>
        <Button type="button" size="xs" variant="outline" onClick={props.onRestart}>
          {t("settings:restart", { value0: app })}
        </Button>
      </div>
    </div>
  );
}
