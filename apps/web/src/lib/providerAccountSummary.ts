import {
  PROVIDER_DISPLAY_NAMES,
  type ProviderKind,
  type ServerProviderStatus,
} from "@synara/contracts";

import {
  getProviderInstanceOptions,
  type AppSettings,
  type ProviderInstanceOption,
} from "~/appSettings";
import { isBetaFeatureOn } from "~/betaFeatures";
import { providerStatusesByInstance } from "~/lib/providerAvailability";
import { providerAccountIdentityLabel } from "~/lib/providerInstancePresentation";
import { providerAccountNeedsSignIn } from "~/lib/providerSetupStatus";
import type { SettingsSearchAccount } from "~/settingsSearchIndex";

export interface ProviderAccountSummary {
  readonly needingSignIn: number;
  readonly searchAccounts: ReadonlyArray<SettingsSearchAccount>;
}

export function isProviderOnAccountsPage(
  provider: ProviderKind,
  disabledProviders: ReadonlyArray<ProviderKind>,
): boolean {
  return isBetaFeatureOn(provider) && !disabledProviders.includes(provider);
}

export function isProviderListedOnAccounts(
  provider: ProviderKind,
  statusByInstance: ReadonlyMap<string, ServerProviderStatus>,
  accounts: ReadonlyArray<ProviderInstanceOption>,
): boolean {
  return (
    statusByInstance.get(provider)?.available !== false ||
    accounts.some((account) => account.provider === provider && !account.isDefault)
  );
}

export function summarizeProviderAccounts(
  settings: AppSettings,
  statuses: ReadonlyArray<ServerProviderStatus>,
): ProviderAccountSummary {
  const statusByInstance = providerStatusesByInstance(statuses);
  const allAccounts = getProviderInstanceOptions(settings);
  const accounts = allAccounts.filter(
    (account) =>
      isProviderOnAccountsPage(account.provider, settings.disabledProviders) &&
      isProviderListedOnAccounts(account.provider, statusByInstance, allAccounts),
  );
  let needingSignIn = 0;
  const searchAccounts = accounts.map((account) => {
    const status = statusByInstance.get(String(account.instanceId));
    if (providerAccountNeedsSignIn({ status, enabled: account.enabled })) needingSignIn += 1;
    return {
      instanceId: String(account.instanceId),
      label: account.label,
      providerLabel: PROVIDER_DISPLAY_NAMES[account.provider],
      identity: providerAccountIdentityLabel(status),
    };
  });
  return { needingSignIn, searchAccounts };
}
