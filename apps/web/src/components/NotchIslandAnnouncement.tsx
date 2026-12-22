import { useQuery } from "@tanstack/react-query";
import { Schema } from "effect";
import { useEffect, type ReactNode } from "react";

import { useLocalStorage } from "~/hooks/useLocalStorage";
import { useTranslation } from "~/i18n";
import { shortcutLabelForCommand } from "~/keybindings";
import { ACCOUNT_BILLING_ENABLED } from "~/lib/accountBillingFlag";
import { CentralIcon } from "~/lib/central-icons";
import { PICTURE_IN_PICTURE_ICON_NAME } from "~/lib/icons";
import { serverConfigQueryOptions } from "~/lib/serverReactQuery";
import { openNewMiniChat } from "~/miniChat/miniChatRequests";
import { isMiniChatAvailable } from "~/miniChat/miniChatWindow";
import { useOnboardingDialogStore } from "~/onboarding/onboardingDialogStore";
import { AnnouncementBackdrop } from "./AnnouncementBackdrop";
import { AnnouncementSheet } from "./AnnouncementSheet";
import { Badge } from "./ui/badge";
import { useClearOfOutsideDialogs } from "./useClearOfOutsideDialogs";

export const NOTCH_ISLAND_ANNOUNCEMENT_STORAGE_KEY = "synara:notch-island-announcement:v1";
const HERO_SCENE_SRC = "/announcements/notch-mini-chat.webp";

const StorageSchema = Schema.Struct({ acknowledged: Schema.Boolean });
const INITIAL_STORAGE: typeof StorageSchema.Type = { acknowledged: false };

export function NotchIslandAnnouncement() {
  const { t } = useTranslation();
  const [storage, setStorage] = useLocalStorage(
    NOTCH_ISLAND_ANNOUNCEMENT_STORAGE_KEY,
    INITIAL_STORAGE,
    StorageSchema,
  );
  const unseen = isMiniChatAvailable() && !storage.acknowledged;
  const newInstallation = useOnboardingDialogStore((state) => state.firstRunCompleted);
  const clear = useClearOfOutsideDialogs(unseen);
  const { data: shortcut = null } = useQuery({
    ...serverConfigQueryOptions(),
    enabled: unseen,
    select: (config) => shortcutLabelForCommand(config.keybindings, "quickChat.toggle"),
  });

  useEffect(() => {
    if (newInstallation && unseen) setStorage({ acknowledged: true });
  }, [newInstallation, setStorage, unseen]);

  const menuItem = t("workspace:popOutInNewWindow");
  return (
    <AnnouncementSheet
      open={unseen && clear && !newInstallation}
      presentation="feature"
      hero={<NotchIslandAnnouncementHero />}
      title={t("workspace:notchLaunch_title")}
      description={t("workspace:notchLaunch_description")}
      details={
        <ul className="m-0 mt-5 flex w-full list-none flex-col gap-3.5 rounded-2xl bg-muted/60 px-4 py-3.5 text-start">
          <FeatureRow
            icon="macbook"
            title={t("workspace:notchLaunch_islandTitle")}
            badge={ACCOUNT_BILLING_ENABLED ? t("workspace:notchLaunch_islandPlan") : null}
          >
            {t("workspace:notchLaunch_islandText")}
          </FeatureRow>
          <FeatureRow
            icon={PICTURE_IN_PICTURE_ICON_NAME}
            title={t("workspace:notchLaunch_miniChatTitle")}
          >
            {shortcut
              ? t("workspace:notchLaunch_miniChatShortcutText", { shortcut, menuItem })
              : t("workspace:notchLaunch_miniChatText", { menuItem })}
          </FeatureRow>
        </ul>
      }
      dismissLabel={t("workspace:notchLaunch_dismiss")}
      confirmLabel={t("workspace:notchLaunch_confirm")}
      onDismiss={() => setStorage({ acknowledged: true })}
      onConfirm={() => {
        setStorage({ acknowledged: true });
        openNewMiniChat();
      }}
    />
  );
}

function FeatureRow({
  icon,
  title,
  badge,
  children,
}: {
  icon: string;
  title: string;
  badge?: string | null;
  children: ReactNode;
}) {
  return (
    <li className="flex items-start gap-2.5 text-ui">
      <CentralIcon name={icon} className="mt-[0.15em] size-4 shrink-0 text-orange-600" />
      <span className="flex min-w-0 flex-col gap-0.5">
        <span className="flex items-center gap-1.5 font-medium text-foreground">
          {title}
          {badge ? (
            <Badge variant="secondary" size="sm">
              {badge}
            </Badge>
          ) : null}
        </span>
        <span className="text-muted-foreground">{children}</span>
      </span>
    </li>
  );
}

function NotchIslandAnnouncementHero() {
  return (
    <div className="absolute inset-0 select-none">
      <AnnouncementBackdrop />
      <img
        src={HERO_SCENE_SRC}
        alt=""
        draggable={false}
        className="absolute inset-0 size-full object-cover"
      />
    </div>
  );
}
