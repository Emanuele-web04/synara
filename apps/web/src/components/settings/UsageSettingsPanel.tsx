import { type ReactNode, useState } from "react";

import { SegmentedPicker } from "../SegmentedPicker";
import { BillingSettingsPanel, SYNARA_PLAN_SECTION_ID } from "./BillingSettingsPanel";
import { ProviderUsageSettingsPanel } from "./ProviderUsageSettingsPanel";
import { UsageAnalyticsPanel } from "./UsageAnalyticsPanel";

type UsageTab = "overview" | "analytics" | "billing";

export function UsageSettingsPanel({
  billingEnabled,
  target,
  overviewExtra,
}: {
  billingEnabled: boolean;
  target: string | null;
  overviewExtra?: ReactNode;
}) {
  const [tab, setTab] = useState<UsageTab>(() =>
    billingEnabled && target === SYNARA_PLAN_SECTION_ID ? "billing" : "overview",
  );
  return (
    <div className="space-y-6">
      <SegmentedPicker<UsageTab>
        ariaLabel="Usage"
        variant="buttons"
        value={tab}
        onValueChange={setTab}
        options={[
          { value: "overview", label: "Overview" },
          { value: "analytics", label: "Analytics" },
          ...(billingEnabled ? [{ value: "billing" as const, label: "Billing" }] : []),
        ]}
      />
      <div>
        {tab === "analytics" ? (
          <UsageAnalyticsPanel />
        ) : tab === "billing" && billingEnabled ? (
          <BillingSettingsPanel />
        ) : (
          <div className="space-y-6">
            <ProviderUsageSettingsPanel />
            {overviewExtra}
          </div>
        )}
      </div>
    </div>
  );
}
