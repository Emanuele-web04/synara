import type { ProviderKind } from "@synara/contracts";
import { UsageIndicator } from "~/components/UsageIndicator";
import type { RateLimitStatus } from "~/lib/rateLimitStatus";

export function EnvironmentUsageSection({
  provider,
  activeInstanceId,
  model,
  rateLimitStatus,
}: {
  provider: ProviderKind;
  activeInstanceId?: string | undefined;
  model?: string | undefined;
  rateLimitStatus?: RateLimitStatus | null | undefined;
}) {
  return (
    <UsageIndicator
      location="environment"
      provider={provider}
      instanceId={activeInstanceId}
      model={model}
      rateLimitStatus={rateLimitStatus}
    />
  );
}
