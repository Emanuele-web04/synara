import { useActiveUsageSelection } from "~/hooks/useActiveUsageSelection";
import { UsageIndicator } from "./UsageIndicator";

export function AppRailUsage(props: { onOpenUsageSettings: () => void; deferUsage?: boolean }) {
  const active = useActiveUsageSelection();
  return <UsageIndicator location="sidebar" {...active} {...props} />;
}
