// FILE: PointAskSettingsRow.tsx
// Purpose: Settings → Mates → On this Mac: the Point and ask switch (a local desktop preference,
//          like AppSnap's), and why it is not working when the desktop could not take ⌥ Space.
// Layer: Settings UI row (desktop, macOS)
// Exports: PointAskSettingsSection

import { useAppSettings } from "~/appSettings";
import { SettingsRow, SettingsSection } from "~/components/settings/SettingsPanelPrimitives";
import { Switch } from "~/components/ui/switch";
import { useTranslation } from "~/i18n";
import { SETTINGS_TARGETS } from "~/settingsNavigation";

import { usePointAskStatus } from "./PointAskCoordinator";

export function PointAskSettingsSection() {
  const { t } = useTranslation();
  const { settings, updateSettings } = useAppSettings();
  const status = usePointAskStatus((store) => store.state);
  if (!window.desktopBridge?.pointAsk) return null;
  const taken = settings.matesPointAndAsk && status?.enabled === true && !status.registered;
  return (
    <SettingsSection title="matesEditor:desktopSection">
      <SettingsRow
        id={SETTINGS_TARGETS.matesPointAndAsk}
        title="matesEditor:pointAndAsk"
        description="matesEditor:pointAndAskDescription"
        status={
          taken ? (
            <span className="text-ui-sm text-destructive">{t("matesEditor:pointAndAskTaken")}</span>
          ) : null
        }
        control={
          <Switch
            checked={settings.matesPointAndAsk}
            aria-label={t("matesEditor:pointAndAsk")}
            onCheckedChange={(checked) => updateSettings({ matesPointAndAsk: checked })}
          />
        }
      />
    </SettingsSection>
  );
}
