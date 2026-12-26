import type { QuickChatPrivateApp } from "@synara/contracts";
import { QUICK_CHAT_PRIVATE_APPS, quickChatPrivateApps } from "@synara/shared/quickChatPrivateApps";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useState } from "react";

import { useAppSettings } from "~/appSettings";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { DisclosureRegion } from "~/components/ui/DisclosureRegion";
import { useTranslation } from "~/i18n";
import { CentralIcon } from "~/lib/central-icons";
import { AddPlusIcon, XIcon } from "~/lib/icons";
import { cn } from "~/lib/utils";

import { SettingResetButton } from "./SettingControls";
import { SettingsRow } from "./SettingsPanelPrimitives";

const TILE_CLASS =
  "relative flex w-18 flex-col items-center gap-1 rounded-lg px-1 pt-2 pb-1.5 text-center text-ui-xs leading-tight text-muted-foreground transition-colors hover:bg-foreground/5 hover:text-foreground";

export function QuickChatPrivateAppsRow() {
  const { t } = useTranslation();
  const { settings, updateSettings } = useAppSettings();
  const [othersOpen, setOthersOpen] = useState(false);
  const choices = settings.quickChatPrivateAppChoices;
  const apps = quickChatPrivateApps(choices);
  const bundleIds = apps.map(({ bundleId }) => bundleId);
  const { data: icons } = useQuery({
    queryKey: ["quickChatPrivateAppIcons", bundleIds],
    queryFn: async () => (await window.desktopBridge?.miniChat?.privateAppIcons?.(bundleIds)) ?? {},
    placeholderData: keepPreviousData,
  });
  const isShown = ({ bundleId }: QuickChatPrivateApp) =>
    icons?.[bundleId] !== undefined || choices.added.some((app) => app.bundleId === bundleId);
  const others = apps.filter((app) => !isShown(app));

  const chooseApp = window.desktopBridge?.miniChat?.choosePrivateApp;
  const preset = choices.added.length === 0 && choices.removed.length === 0;
  const add = async () => {
    const app = await chooseApp?.();
    if (!app || bundleIds.includes(app.bundleId)) return;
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
  const removeButton = ({ bundleId, name }: QuickChatPrivateApp, className: string) => (
    <Button
      variant="ghost"
      size="icon-xs"
      shape="capsule"
      className={cn("size-4.5", className)}
      aria-label={t("settings:quickChatPrivateAppsRemove", { name })}
      onClick={() => remove(bundleId)}
    >
      <XIcon aria-hidden className="size-3" />
    </Button>
  );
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
    >
      {icons ? (
        <>
          <ul
            className="-mx-1.5 flex flex-wrap gap-1 pt-2.5"
            aria-label={t("settings:quickChatPrivateApps")}
          >
            {apps.filter(isShown).map((app) => (
              <li key={app.bundleId} className={cn("group/app", TILE_CLASS)} title={app.bundleId}>
                <span className="grid size-10 place-items-center">
                  {icons[app.bundleId] ? (
                    <img src={icons[app.bundleId]} alt="" className="size-10" draggable={false} />
                  ) : (
                    <CentralIcon name="apps" className="size-7 opacity-60" />
                  )}
                </span>
                <span className="line-clamp-2 max-w-full break-words">{app.name}</span>
                {removeButton(
                  app,
                  "absolute end-2 top-1 bg-foreground text-background opacity-0 transition-opacity hover:bg-foreground hover:text-background focus-visible:opacity-100 group-hover/app:opacity-100 pointer-coarse:opacity-100",
                )}
              </li>
            ))}
            {chooseApp ? (
              <li>
                <button
                  type="button"
                  className={cn(
                    TILE_CLASS,
                    "outline-none focus-visible:ring-2 focus-visible:ring-ring",
                  )}
                  onClick={() => void add()}
                >
                  <span className="grid size-10 place-items-center">
                    <span className="grid size-8 place-items-center rounded-lg border border-foreground/25 border-dashed">
                      <AddPlusIcon aria-hidden className="size-4" />
                    </span>
                  </span>
                  {t("settings:quickChatPrivateAppsAdd")}
                </button>
              </li>
            ) : null}
          </ul>
          {others.length > 0 ? (
            <div className="pt-2 text-ui-sm text-muted-foreground">
              {t("settings:quickChatPrivateAppsOthers", { count: others.length })}{" "}
              <button
                type="button"
                aria-expanded={othersOpen}
                className="rounded-sm font-medium text-foreground underline decoration-foreground/30 underline-offset-3 outline-none hover:decoration-foreground focus-visible:ring-2 focus-visible:ring-ring"
                onClick={() => setOthersOpen(!othersOpen)}
              >
                {othersOpen ? t("chat:hide") : t("chat:show")}
              </button>
              <DisclosureRegion open={othersOpen}>
                <ul className="flex flex-wrap gap-1.5 pt-2.5">
                  {others.map((app) => (
                    <li key={app.bundleId}>
                      <Badge variant="outline" size="lg" className="pe-0.5" title={app.bundleId}>
                        {app.name}
                        {removeButton(app, "")}
                      </Badge>
                    </li>
                  ))}
                </ul>
              </DisclosureRegion>
            </div>
          ) : null}
        </>
      ) : null}
    </SettingsRow>
  );
}
