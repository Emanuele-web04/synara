import { SafariAccessSetupButton } from "~/components/SafariAccessOnboarding";
import { ProductAnalyticsSettingsPanel } from "~/components/settings/ProductAnalyticsSettingsPanel";

export function PrivacySettingsView() {
  return (
    <div className="space-y-6">
      <SafariAccessSetupButton />
      <ProductAnalyticsSettingsPanel />
    </div>
  );
}
