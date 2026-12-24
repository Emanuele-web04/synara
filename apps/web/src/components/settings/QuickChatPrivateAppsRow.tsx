import { QUICK_CHAT_PRIVATE_APPS, quickChatPrivateApps } from "@synara/shared/quickChatPrivateApps";

import { useAppSettings } from "~/appSettings";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { useTranslation } from "~/i18n";
import { XIcon } from "~/lib/icons";

import { SettingResetButton } from "./SettingControls";
import { SettingsRow } from "./SettingsPanelPrimitives";

export function QuickChatPrivateAppsRow() {
  const { t } = useTranslation();
  const { settings, updateSettings } = useAppSettings();
  const choices = settings.quickChatPrivateAppChoices;
  const apps = quickChatPrivateApps(choices);
  const chooseApp = window.desktopBridge?.miniChat?.choosePrivateApp;
  const preset = choices.added.length === 0 && choices.removed.length === 0;
  const add = async () => {
    const app = await chooseApp?.();
    if (!app || apps.some(({ bundleId }) => bundleId === app.bundleId)) return;
    const isPreset = QUICK_CHAT_PRIVATE_APPS.some(({ bundleId }) => bundleId === app.bundleId);
    updateSettings({
      quickChatPrivateAppChoices: {
        added: isPreset ? choices.added : [...choices.added, app],
        removed: choices.removed.filter((bundleId) => bundleId !== app.bundleId),
      },
    });
  };
  const remove = (bundleId: string) => {
    const isAdded = choices.added.some((app) => app.bundleId === bundleId);
    updateSettings({
      quickChatPrivateAppChoices: {
        added: choices.added.filter((app) => app.bundleId !== bundleId),
        removed: isAdded ? choices.removed : [...choices.removed, bundleId],
      },
    });
  };
  return (
    <SettingsRow
      id="setting-quick-chat-private-apps"
      title="settings:quickChatPrivateApps"
      description="settings:quickChatPrivateAppsDescription"
      resetAction={
        preset ? null : (
          <SettingResetButton
            label={t("settings:quickChatPrivateApps")}
            onClick={() =>
              updateSettings({ quickChatPrivateAppChoices: { added: [], removed: [] } })
            }
          />
        )
      }
      control={
        chooseApp ? (
          <Button variant="outline" size="sm" onClick={() => void add()}>
            {t("settings:quickChatPrivateAppsAdd")}
          </Button>
        ) : null
      }
    >
      <ul className="flex flex-wrap gap-1.5 pt-3" aria-label={t("settings:quickChatPrivateApps")}>
        {apps.map((app) => (
          <li key={app.bundleId}>
            <Badge variant="outline" size="lg" className="pe-0.5" title={app.bundleId}>
              {app.name}
              <Button
                variant="ghost"
                size="icon-xs"
                shape="capsule"
                className="size-4.5"
                aria-label={t("settings:quickChatPrivateAppsRemove", { name: app.name })}
                onClick={() => remove(app.bundleId)}
              >
                <XIcon aria-hidden className="size-3" />
              </Button>
            </Badge>
          </li>
        ))}
      </ul>
    </SettingsRow>
  );
}
