import type { AccountBillingStatus } from "@synara/contracts";

export const REMOTE_BILLING_MAX_STATUS_AGE_MS = 60_000;

export type RemoteBillingAccessDecision =
  | { readonly allowed: true; readonly reason: "allowed" }
  | {
      readonly allowed: false;
      readonly reason: "subscription_required" | "billing_unavailable";
    };

export interface RemoteBillingAccessInput {
  readonly enforcementEnabled?: boolean;
  readonly status?:
    | Pick<AccountBillingStatus, "available" | "access" | "checkedAt" | "validUntil">
    | null
    | undefined;
  readonly nowMs?: number;
  readonly maxStatusAgeMs?: number;
}

export function decideRemoteBillingAccess(
  input: RemoteBillingAccessInput = {},
): RemoteBillingAccessDecision {
  if (input.enforcementEnabled !== true) return { allowed: true, reason: "allowed" };

  const { status } = input;
  const nowMs = input.nowMs ?? Date.now();
  const maxAgeMs = input.maxStatusAgeMs ?? REMOTE_BILLING_MAX_STATUS_AGE_MS;
  const checkedAtMs = status?.checkedAt ? Date.parse(status.checkedAt) : Number.NaN;
  if (
    status?.available !== true ||
    !Number.isSafeInteger(nowMs) ||
    !Number.isSafeInteger(maxAgeMs) ||
    maxAgeMs <= 0 ||
    maxAgeMs > REMOTE_BILLING_MAX_STATUS_AGE_MS ||
    !Number.isFinite(checkedAtMs) ||
    checkedAtMs > nowMs ||
    nowMs - checkedAtMs >= maxAgeMs
  )
    return { allowed: false, reason: "billing_unavailable" };

  if (status.access !== "granted")
    return {
      allowed: false,
      reason: status.access === "none" ? "subscription_required" : "billing_unavailable",
    };

  if (status.validUntil !== null) {
    const validUntilMs = Date.parse(status.validUntil);
    if (!Number.isFinite(validUntilMs) || validUntilMs <= nowMs)
      return { allowed: false, reason: "billing_unavailable" };
  }
  return { allowed: true, reason: "allowed" };
}

export interface StoredBillingAccess {
  readonly accessGranted: boolean;
  readonly validUntil: string | null;
}

/** Renewals arrive by webhook after the old period ends; without this grace, paying subscribers' pages 404 at each renewal. */
export const PROFILE_RENEWAL_GRACE_MS = 24 * 60 * 60 * 1000;

export function isProfileBillingEntitled(input: {
  readonly enforcementEnabled?: boolean;
  readonly stored?: StoredBillingAccess | null | undefined;
  readonly nowMs?: number;
}): boolean {
  if (input.enforcementEnabled !== true) return true;
  const { stored } = input;
  if (stored?.accessGranted !== true) return false;
  if (stored.validUntil === null) return true;
  const validUntilMs = Date.parse(stored.validUntil);
  return (
    Number.isFinite(validUntilMs) &&
    validUntilMs + PROFILE_RENEWAL_GRACE_MS > (input.nowMs ?? Date.now())
  );
}
