// FILE: FeatureTourDialog.tsx
// Purpose: Runs the app tour when the user replays it from Settings. It never starts on
//          its own: first launch shows only onboarding. The tour itself is AppTour.
// Layer: Root web overlay

import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";

import { AppTour } from "~/featureTour/AppTour";
import { useFeatureTourStore } from "~/featureTour/store";
import { serverConfigQueryOptions } from "~/lib/serverReactQuery";
import { useOnboardingDialogStore } from "~/onboarding/onboardingDialogStore";
import { useProjectImportDialogStore } from "~/projectImport/projectImportDialogStore";
import { useAnnouncementSheetSlotStore } from "./announcementSheetSlot";

/** Wait for other dialogs to leave the DOM, including their exit transitions. */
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
          // Base UI toasts also have dialog/alertdialog roles. Waiting for those
          // would delay the slot handoff until their timeout (or manual dismissal).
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
  const installation = useQuery({
    ...serverConfigQueryOptions(),
    select: (config) => config.worktreesDir,
  }).data;
  const startupBlocking = useOnboardingDialogStore(
    (state) => !state.startupGateSettled || state.isOpen || state.betaWelcomePending,
  );
  const importing = useProjectImportDialogStore((state) => state.isOpen);
  const owner = useAnnouncementSheetSlotStore((state) => state.owner);
  const replay = useFeatureTourStore((state) => state.replay);
  const otherDialog = useOtherDialogOpen(replay);
  const [ready, setReady] = useState(false);
  const blocked = startupBlocking || importing || otherDialog;
  // The quiet interval lets a closing dialog's exit animation settle first.
  useEffect(() => {
    if (!replay || blocked || owner !== null || ready) return;
    const timer = window.setTimeout(() => setReady(true), 350);
    return () => window.clearTimeout(timer);
  }, [blocked, owner, ready, replay]);

  const dismiss = () => {
    setReady(false);
    useFeatureTourStore.getState().close();
  };
  const open = Boolean(installation && replay && ready && !blocked);
  return <AppTour key="replay" open={open} replay onDismiss={dismiss} />;
}
