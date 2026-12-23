import { Schema } from "effect";
import { useEffect } from "react";

import { useFeatureTourStore } from "~/featureTour/store";
import { useLocalStorage } from "~/hooks/useLocalStorage";
import { useIsMobile } from "~/hooks/useMediaQuery";
import { useTranslation } from "~/i18n";
import { useOnboardingDialogStore } from "~/onboarding/onboardingDialogStore";
import { AnnouncementSheet } from "../AnnouncementSheet";
import { useAnnouncementSheetSlotStore } from "../announcementSheetSlot";
import { Badge } from "../ui/badge";
import { useClearOfOutsideDialogs } from "../useClearOfOutsideDialogs";
import { InfinityIntroHero } from "./InfinityIntroHero";

export const INFINITY_ANNOUNCEMENT_STORAGE_KEY = "synara:infinity-announcement:v1";

const StorageSchema = Schema.Struct({ acknowledged: Schema.Boolean });
const INITIAL_STORAGE: typeof StorageSchema.Type = { acknowledged: false };

export function InfinityAnnouncement() {
  const { t } = useTranslation();
  const [storage, setStorage] = useLocalStorage(
    INFINITY_ANNOUNCEMENT_STORAGE_KEY,
    INITIAL_STORAGE,
    StorageSchema,
  );
  // On phones the rail sits in a closed sheet, so the tour would have no button to point at.
  const unseen = !useIsMobile() && !storage.acknowledged;
  const newInstallation = useOnboardingDialogStore((state) => state.firstRunCompleted);
  const clear = useClearOfOutsideDialogs(unseen);

  useEffect(() => {
    if (newInstallation && unseen) setStorage({ acknowledged: true });
  }, [newInstallation, setStorage, unseen]);

  const acknowledge = () => {
    setStorage({ acknowledged: true });
    // Handing off on every exit keeps the other startup sheets for a later launch.
    useAnnouncementSheetSlotStore.getState().handOff();
  };

  return (
    <AnnouncementSheet
      open={unseen && !newInstallation}
      ready={clear}
      presentation="feature"
      hero={<InfinityIntroHero />}
      title={
        <span className="flex items-center justify-center gap-2">
          {t("workspace:infinityIntroTitle")}
          <Badge variant="secondary" size="sm">
            {t("workspace:beta")}
          </Badge>
        </span>
      }
      description={t("workspace:infinityIntroDescription")}
      dismissLabel={t("common:notNow")}
      confirmLabel={t("workspace:infinityIntroConfirm")}
      onDismiss={acknowledge}
      onConfirm={() => {
        acknowledge();
        useFeatureTourStore.getState().open("infinity");
      }}
    />
  );
}
