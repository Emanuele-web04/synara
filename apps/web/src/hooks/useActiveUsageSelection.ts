import type { ProviderInstanceId, ProviderKind } from "@synara/contracts";
import { useLayoutEffect } from "react";
import { create } from "zustand";

interface UsageSelection {
  provider: ProviderKind;
  instanceId: ProviderInstanceId;
  model: string;
}

// The focused composer resolves draft picks, account handoffs and provider fallbacks.
export const useActiveUsageSelection = create<UsageSelection | null>(() => null);

export function usePublishUsageSelection(active: boolean, selection: UsageSelection) {
  const { provider, instanceId, model } = selection;
  useLayoutEffect(() => {
    if (!active) return;
    const current = { provider, instanceId, model };
    useActiveUsageSelection.setState(current, true);
    return () => {
      if (useActiveUsageSelection.getState() === current) {
        useActiveUsageSelection.setState(null, true);
      }
    };
  }, [active, provider, instanceId, model]);
}
