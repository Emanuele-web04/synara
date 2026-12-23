import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";

import { AppTour } from "~/featureTour/AppTour";
import { APP_TOURS, type AppTourId } from "~/featureTour/content";
import { useFeatureTourStore } from "~/featureTour/store";
import { useTranslation } from "~/i18n";
import { serverConfigQueryOptions } from "~/lib/serverReactQuery";
import { useOnboardingDialogStore } from "~/onboarding/onboardingDialogStore";
import { useProjectImportDialogStore } from "~/projectImport/projectImportDialogStore";
import { useAnnouncementSheetSlotStore } from "./announcementSheetSlot";

function useOtherDialogOpen(enabled: boolean) {
  const [open, setOpen] = useState(true);
  useEffect(() => {
    if (!enabled) return;
    const update = () =>
      setOpen(
        Array.from(
          document.querySelectorAll(
            '[role="dialog"]:not([data-feature-tour]), [role="alertdialog"]',
          ),
        ).some(
          // Base UI toasts also have dialog/alertdialog roles; waiting for them would delay the slot handoff until their timeout.
          (dialog) =>
            !dialog.closest('[data-slot="toast-viewport"], [data-slot="toast-viewport-anchored"]'),
        ),
      );
    update();
    const observer = new MutationObserver(update);
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["role"],
    });
    return () => observer.disconnect();
  }, [enabled]);
  return enabled && open;
}

export function FeatureTourDialog() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const installation = useQuery({
    ...serverConfigQueryOptions(),
    select: (config) => config.worktreesDir,
  }).data;
  const startupBlocking = useOnboardingDialogStore(
    (state) => !state.startupGateSettled || state.isOpen,
  );
  const importing = useProjectImportDialogStore((state) => state.isOpen);
  const owner = useAnnouncementSheetSlotStore((state) => state.owner);
  const requested = useFeatureTourStore((state) => state.tour);
  const [tour, setTour] = useState<AppTourId>("highlights");
  if (requested !== null && requested !== tour) setTour(requested);
  const wanted = requested !== null;
  const otherDialog = useOtherDialogOpen(wanted);
  const [ready, setReady] = useState(false);
  const blocked = startupBlocking || importing || otherDialog;
  useEffect(() => {
    if (!wanted || blocked || owner !== null || ready) return;
    const timer = window.setTimeout(() => setReady(true), 350);
    return () => window.clearTimeout(timer);
  }, [blocked, owner, ready, wanted]);

  const dismiss = () => {
    setReady(false);
    useFeatureTourStore.getState().close();
  };
  const openInfinity = () => {
    dismiss();
    void navigate({ to: "/infinity" });
  };
  return (
    <AppTour
      open={Boolean(installation && wanted && ready && !blocked)}
      steps={APP_TOURS[tour]}
      onDismiss={dismiss}
      {...(tour === "infinity"
        ? { finish: { label: t("onboarding:infinityTourFinish"), run: openInfinity } }
        : {})}
    />
  );
}
