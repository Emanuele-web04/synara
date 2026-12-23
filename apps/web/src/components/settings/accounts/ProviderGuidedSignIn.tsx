import { useEffect, useLayoutEffect, useRef } from "react";

import { useAppSettings } from "~/appSettings";

import { type ProviderSignInAccount, useProviderAccountSignIn } from "./providerAccountShared";

export function ProviderGuidedSignIn(props: {
  readonly account: ProviderSignInAccount;
  readonly savedLoginExpired?: boolean;
  readonly onClosed: (signedIn: boolean) => void;
}) {
  const { updateSettingsAndWait } = useAppSettings();
  const onClosedRef = useRef(props.onClosed);
  useLayoutEffect(() => {
    onClosedRef.current = props.onClosed;
  });
  const { startSignIn, signInDialog } = useProviderAccountSignIn(updateSettingsAndWait, {
    closeWhenAuthenticated: true,
    savedLoginExpired: props.savedLoginExpired === true,
    onClosed: (signedIn) => onClosedRef.current(signedIn),
  });

  const startedRef = useRef(false);
  useEffect(() => {
    if (startedRef.current) return;
    startedRef.current = true;
    void startSignIn(props.account).then((opened) => {
      if (!opened) onClosedRef.current(false);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return signInDialog;
}
