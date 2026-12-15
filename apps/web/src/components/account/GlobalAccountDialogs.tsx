import { lazy, Suspense, useEffect, useState } from "react";
import { useAccount } from "~/hooks/useAccount";
import { useProfileThemeAccentSync } from "~/hooks/useProfileThemeAccentSync";
import { useOnboardingDialogStore } from "~/onboarding/onboardingDialogStore";
import { useAccountDialogStore } from "./accountDialogStore";

const OnboardingDialog = lazy(() =>
  import("./OnboardingDialog").then((module) => ({ default: module.OnboardingDialog })),
);
const SignInDialog = lazy(() =>
  import("./SignInDialog").then((module) => ({ default: module.SignInDialog })),
);

export function GlobalAccountDialogs() {
  const account = useAccount();
  useProfileThemeAccentSync(account);
  const view = useAccountDialogStore((state) => state.view);
  const openOnboarding = useAccountDialogStore((state) => state.openOnboarding);
  const close = useAccountDialogStore((state) => state.close);
  const tourOpen = useOnboardingDialogStore((state) => state.isOpen);

  const needsOnboarding =
    !tourOpen &&
    account.profileSyncEnabled &&
    account.me !== null &&
    (account.me.profile ?? null) === null;
  useEffect(() => {
    if (needsOnboarding && view !== "onboarding") openOnboarding();
  }, [needsOnboarding, view, openOnboarding]);

  // Account status, not the sign-in RPC promise, is the authority: completeSso can time out while the session lands.
  const signedInProfile = account.me === null ? undefined : (account.me.profile ?? null);
  useEffect(() => {
    if (view !== "sign-in" || signedInProfile === undefined) return;
    if (account.profileSyncEnabled && signedInProfile === null) {
      openOnboarding();
    } else {
      close();
    }
  }, [view, signedInProfile, openOnboarding, close, account.profileSyncEnabled]);

  const [hasOpenedSignIn, setHasOpenedSignIn] = useState(false);
  const [hasOpenedOnboarding, setHasOpenedOnboarding] = useState(false);
  useEffect(() => {
    if (view === "sign-in") setHasOpenedSignIn(true);
    if (view === "onboarding") setHasOpenedOnboarding(true);
  }, [view]);

  return (
    <>
      {view === "sign-in" || hasOpenedSignIn ? (
        <Suspense fallback={null}>
          <SignInDialog
            open={view === "sign-in"}
            onOpenChange={(open) => {
              if (!open) close();
            }}
            onSignedIn={(status) => {
              if (
                account.profileSyncEnabled &&
                status.state === "signed-in" &&
                (status.me.profile ?? null) === null
              ) {
                openOnboarding();
              } else {
                close();
              }
            }}
          />
        </Suspense>
      ) : null}
      {account.profileSyncEnabled &&
      account.me &&
      (view === "onboarding" || hasOpenedOnboarding) ? (
        <Suspense fallback={null}>
          <OnboardingDialog open={view === "onboarding"} me={account.me} onFinished={close} />
        </Suspense>
      ) : null}
    </>
  );
}
