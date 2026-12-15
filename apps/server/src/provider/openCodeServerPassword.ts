import type { ProviderInstanceId, ProviderKind } from "@synara/contracts";

export function canUseDefaultOpenCodeServerPassword(
  provider: ProviderKind,
  instanceId: ProviderInstanceId | string | undefined,
): boolean {
  return instanceId === undefined || instanceId === provider;
}
