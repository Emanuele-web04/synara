import type { QuickChatPrivateApp } from "@synara/contracts";

/** Password managers, and the banks and money apps whose iPhone and iPad apps run on Apple silicon Macs. */
export const QUICK_CHAT_PRIVATE_APPS: readonly QuickChatPrivateApp[] = [
  { bundleId: "com.1password.1password", name: "1Password" },
  { bundleId: "com.agilebits.onepassword7", name: "1Password 7" },
  { bundleId: "com.apple.Passwords", name: "Passwords" },
  { bundleId: "com.apple.keychainaccess", name: "Keychain Access" },
  { bundleId: "com.bitwarden.desktop", name: "Bitwarden" },
  { bundleId: "com.dashlane.dashlanephonefinal", name: "Dashlane" },
  { bundleId: "com.chase", name: "Chase" },
  { bundleId: "com.bankofamerica.BofA", name: "Bank of America" },
  { bundleId: "com.wf.mobilebanking", name: "Wells Fargo" },
  { bundleId: "com.capitalone.enterprisemobilebanking", name: "Capital One" },
  { bundleId: "com.citigroup.citimobile", name: "Citi" },
  { bundleId: "com.usbank.icmobilebanking", name: "U.S. Bank" },
  { bundleId: "com.americanexpress.amexservice", name: "American Express" },
  { bundleId: "com.discoverfinancial.mobile", name: "Discover" },
  { bundleId: "com.schwab.schwabmobile", name: "Schwab" },
  { bundleId: "com.fidelity.watchlist", name: "Fidelity" },
  { bundleId: "com.yourcompany.PPClient", name: "PayPal" },
  { bundleId: "net.kortina.labs.Venmo", name: "Venmo" },
  { bundleId: "com.revolut.revolut", name: "Revolut" },
  { bundleId: "com.transferwise.Transferwise", name: "Wise" },
  { bundleId: "io.b2a.BankProd", name: "Monzo" },
  { bundleId: "com.robinhood.release.Robinhood", name: "Robinhood" },
  { bundleId: "com.vilcsak.bitcoin2", name: "Coinbase" },
];

/** Only the user's own changes are saved, so apps added to the list later reach everyone. */
export interface QuickChatPrivateAppChoices {
  readonly added: readonly QuickChatPrivateApp[];
  /** Bundle identifiers taken off the list. */
  readonly removed: readonly string[];
}

export function quickChatPrivateApps(choices: QuickChatPrivateAppChoices): QuickChatPrivateApp[] {
  return [
    ...QUICK_CHAT_PRIVATE_APPS.filter(({ bundleId }) => !choices.removed.includes(bundleId)),
    ...choices.added,
  ];
}

export const MAX_QUICK_CHAT_PRIVATE_APPS = 200;

export function isBundleIdentifier(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._-]{0,254}$/.test(value);
}
