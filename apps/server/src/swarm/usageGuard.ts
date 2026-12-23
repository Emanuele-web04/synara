import type {
  ModelSelection,
  ProviderKind,
  ServerProviderUsageSnapshot,
  SwarmUsageHold,
} from "@synara/contracts";
import { defaultInstanceIdForProvider } from "@synara/shared/providerInstances";

type Account = Pick<ModelSelection, "provider" | "instanceId">;

export type UsageReading =
  | { readonly kind: "metered"; readonly usedPercent: number; readonly resetsAt: string | null }
  | { readonly kind: "unmetered" }
  | { readonly kind: "unreadable" };

const accountInstanceId = (account: Account) =>
  account.instanceId ?? defaultInstanceIdForProvider(account.provider);

export const usageAccountKey = (account: Account): string =>
  JSON.stringify([account.provider, accountInstanceId(account)]);

/** The fullest window decides, because any exhausted window stops the account. */
export function readAccountUsage(
  snapshots: readonly ServerProviderUsageSnapshot[],
  account: Account,
  nowMs: number,
): UsageReading {
  const instanceId = accountInstanceId(account);
  const snapshot = snapshots.find(
    (entry) =>
      entry.provider === account.provider &&
      (entry.instanceId ?? defaultInstanceIdForProvider(entry.provider)) === instanceId,
  );
  if (!snapshot || snapshot.status === "unsupported") return { kind: "unmetered" };
  if (snapshot.status === "error" || snapshot.status === "needs-auth") {
    return { kind: "unreadable" };
  }
  const metered = snapshot.limits.filter((limit) => limit.usedPercent !== undefined);
  if (metered.length === 0) return { kind: "unmetered" };
  let usedPercent = 0;
  let resetsAt: string | null = null;
  for (const limit of metered) {
    if (limit.resetsAt !== undefined && Date.parse(limit.resetsAt) <= nowMs) continue;
    if (limit.usedPercent! < usedPercent) continue;
    usedPercent = limit.usedPercent!;
    resetsAt = limit.resetsAt ?? null;
  }
  return { kind: "metered", usedPercent, resetsAt };
}

/** Accounts that were readable when the plan was approved hold new work when they stop being readable. */
export function usageHoldFor(input: {
  readonly account: Account;
  readonly reading: UsageReading;
  readonly stopPercent: number;
  readonly unmeteredProviders: readonly ProviderKind[];
}): SwarmUsageHold | null {
  const base = {
    provider: input.account.provider,
    instanceId: accountInstanceId(input.account),
  };
  if (input.reading.kind === "metered") {
    return input.reading.usedPercent >= input.stopPercent
      ? { ...base, usedPercent: input.reading.usedPercent, resetsAt: input.reading.resetsAt }
      : null;
  }
  if (input.unmeteredProviders.includes(input.account.provider)) return null;
  return { ...base, usedPercent: null, resetsAt: null };
}
