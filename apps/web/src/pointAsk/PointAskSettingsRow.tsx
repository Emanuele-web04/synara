// Point and ask preferences apply to this Mac only.
import { POINT_ASK_SHORTCUTS, type PointAskShortcut } from "@synara/contracts";
import {
  SettingsSegmentedControl,
  SettingsSelectControl,
} from "~/components/settings/SettingControls";
import { SelectItem } from "~/components/ui/select";
import { useMatesStore } from "~/mates/matesStore";
import { orderedMates } from "~/mates/matesState.logic";
import { useAppSettings } from "~/appSettings";
import { SettingsRow, SettingsSection } from "~/components/settings/SettingsPanelPrimitives";
import { Switch } from "~/components/ui/switch";
import { useTranslation } from "~/i18n";
import { SETTINGS_TARGETS } from "~/settingsNavigation";

import { usePointAskStatus } from "./PointAskCoordinator";

const labels: Record<PointAskShortcut, string> = {
  "Alt+Space": "⌥ Space",
  "Alt+Shift+Space": "⌥ ⇧ Space",
  "Control+Alt+Space": "⌃ ⌥ Space",
};

export function PointAskSettingsSection() {
  const { t } = useTranslation();
  const { settings, updateSettings } = useAppSettings();
  const status = usePointAskStatus((store) => store.state);
  const mates = useMatesStore((store) => store.data.mates);
  if (!window.desktopBridge?.pointAsk) return null;
  const { main, pinned, others } = orderedMates(mates);
  const recipient =
    settings.pointAskMateId === null ? main : mates.find((m) => m.id === settings.pointAskMateId);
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
      {settings.matesPointAndAsk ? (
        <>
          <SettingsRow
            title="matesEditor:pointAskShortcut"
            description="matesEditor:pointAskShortcutDetail"
            control={
              <SettingsSelectControl
                ariaLabel={t("matesEditor:pointAskShortcut")}
                value={settings.pointAskShortcut}
                valueContent={labels[settings.pointAskShortcut]}
                onValueChange={(value) => {
                  const shortcut = POINT_ASK_SHORTCUTS.find((key) => key === value);
                  if (shortcut) updateSettings({ pointAskShortcut: shortcut });
                }}
              >
                {POINT_ASK_SHORTCUTS.map((key) => (
                  <SelectItem key={key} value={key}>
                    {labels[key]}
                  </SelectItem>
                ))}
              </SettingsSelectControl>
            }
          />
          {main && (mates.length > 1 || !recipient) ? (
            <SettingsRow
              title="matesEditor:pointAskMate"
              description="matesEditor:pointAskMateDetail"
              control={
                <SettingsSelectControl
                  ariaLabel={t("matesEditor:pointAskMate")}
                  value={recipient?.id ?? null}
                  valueContent={recipient?.name ?? t("mates:pointAsk_missing")}
                  onValueChange={(id) =>
                    updateSettings({ pointAskMateId: id === main.id ? null : id })
                  }
                >
                  {[main, ...pinned, ...others].map((mate) => (
                    <SelectItem key={mate.id} value={mate.id}>
                      {mate.name}
                    </SelectItem>
                  ))}
                </SettingsSelectControl>
              }
            />
          ) : null}
          <SettingsRow
            title="matesEditor:pointAskEdge"
            description="matesEditor:pointAskEdgeDetail"
            control={
              <SettingsSegmentedControl<"left" | "right">
                value={settings.pointAskEdge}
                options={[
                  { value: "left", label: "matesEditor:pointAskLeft" },
                  { value: "right", label: "matesEditor:pointAskRight" },
                ]}
                ariaLabel={t("matesEditor:pointAskEdge")}
                onValueChange={(pointAskEdge) => updateSettings({ pointAskEdge })}
              />
            }
          />
        </>
      ) : null}
    </SettingsSection>
  );
}
