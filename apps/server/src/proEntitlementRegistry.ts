import type { AccountBillingStatus } from "@synara/contracts";

export type ProEntitlementReason =
  | "pro"
  | "signed-out"
  | "not-subscribed"
  | "expired"
  | "unverified";

export interface ProEntitlement {
  readonly pro: boolean;
  readonly reason: ProEntitlementReason;
  readonly validUntil: string | null;
}

export interface ProEntitlementSource {
  current(): ProEntitlement;
  identity?(): { apiIssuer: string; userId: string; organizationId: string | null } | null;
  refresh(): Promise<void>;
  signedOut(): void;
  observe(status: AccountBillingStatus): void;
  settled?(): Promise<void>;
}

const UNREGISTERED: ProEntitlement = { pro: false, reason: "unverified", validUntil: null };

let source: ProEntitlementSource | undefined;
const listeners = new Set<() => void>();

export function registerProEntitlement(next: ProEntitlementSource | undefined): void {
  source = next;
  emitProEntitlementChange();
}

export function currentAccountIdentity() {
  return source?.identity?.() ?? null;
}

export function currentProEntitlement(): ProEntitlement {
  try {
    return source?.current() ?? UNREGISTERED;
  } catch {
    return UNREGISTERED;
  }
}

export function onProEntitlementChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function emitProEntitlementChange(): void {
  for (const listener of listeners) {
    try {
      listener();
    } catch {}
  }
}

export async function settledProEntitlement(): Promise<void> {
  try {
    await source?.settled?.();
  } catch {}
}

export function nudgeProEntitlement(options?: { readonly signedOut?: boolean }): void {
  try {
    if (options?.signedOut) source?.signedOut();
    void source?.refresh().catch(() => undefined);
  } catch {}
}

export function observeAccountBillingStatus(status: AccountBillingStatus): void {
  try {
    source?.observe(status);
  } catch {}
}
