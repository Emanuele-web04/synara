import type { ProviderThreadSnapshot } from "./Services/ProviderAdapter.ts";

export function snapshotProviderTurns(
  turns: ProviderThreadSnapshot["turns"],
): ProviderThreadSnapshot["turns"] {
  return turns.map(({ id, items }) => ({ id, items: [...items] }));
}
