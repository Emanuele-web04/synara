import { useEffect, useLayoutEffect, useRef } from "react";

import { useAppSettings } from "~/appSettings";

import { type ProviderSignInAccount, useProviderAccountSignIn } from "./providerAccountShared";

export function ProviderGuidedSignIn(props: {
  readonly account: ProviderSignInAccount;
  /** Runs when the sign-in window closes or could not open. */
  readonly onClosed: () => void;
}) {
  const { updateSettingsAndWait } = useAppSettings();
  const onClosedRef = useRef(props.onClosed);
  useLayoutEffect(() => {
    onClosedRef.current = props.onClosed;
  });
  const { startSignIn, signInDialog } = useProviderAccountSignIn(updateSettingsAndWait, {
    closeWhenAuthenticated: true,
    onClosed: () => onClosedRef.current(),
  });

  const startedRef = useRef(false);
  useEffect(() => {
    if (startedRef.current) return;
    startedRef.current = true;
    void startSignIn(props.account).then((opened) => {
      if (!opened) onClosedRef.current();
    });
    // Mounting is the request: the account is fixed for this instance's lifetime.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return signInDialog;
}
