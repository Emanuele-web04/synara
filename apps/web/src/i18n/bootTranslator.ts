const BOOT_FALLBACK_MESSAGES: Readonly<Record<string, string>> = {
  "common:signedOutSynara": "Signed out · Synara",
  "common:sessionClosed": "Session closed",
  "common:thisBrowserNoLongerControlsSynara": "This browser no longer controls Synara.",
  "common:theSessionAndItsLiveConnectionsWereRevokedTo":
    "The session and its live connections were revoked. To reconnect, generate a fresh pairing link from an active owner session and open it in this browser.",
  "common:pairingFailedSynara": "Pairing failed · Synara",
  "common:securePairingInterrupted": "Secure pairing interrupted",
  "common:thisPairingLinkCouldNotBeUsed": "This pairing link could not be used.",
  "common:theLinkMayBeIncompleteExpiredOrAlreadyUsed":
    "The link may be incomplete, expired, or already used. Generate a new pairing link from the Synara server and try again.",
};

type BootTranslator = (message: string) => string;

let registeredTranslator: BootTranslator | null = null;

export function registerBootTranslator(translator: BootTranslator): void {
  registeredTranslator = translator;
}

/** Translates a pre-React bootstrap message using live i18n if loaded, else the English fallback. */
export function t(message: string): string {
  if (registeredTranslator !== null) {
    return registeredTranslator(message);
  }
  return BOOT_FALLBACK_MESSAGES[message] ?? message;
}
