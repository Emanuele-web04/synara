/**
 * proEntitlementRegistry - the seam between the Synara Pro monitor and its readers.
 *
 * The monitor is constructed in the server program (main.ts); the account RPCs,
 * the canvas gates and the agent gateway live in other layers. Like
 * accountUsageReporterRegistry, this tiny registry decouples them: the program
 * registers the live monitor, readers ask it synchronously, and the account
 * session nudges it after a sign-in or sign-out. With nothing registered (a
 * test layer, a CLI command) nobody holds Pro: it never grants by default.
 *
 * @module proEntitlementRegistry
 */
import type { AccountBillingStatus } from "@synara/contracts";

export type ProEntitlementReason =
  /** A confirmed subscription, live or within its offline grace. */
  | "pro"
  | "signed-out"
  /** The account service answered: this account has no paid access. */
  | "not-subscribed"
  /** The last confirmation is older than its paid period plus the offline grace. */
  | "expired"
  /** Nothing trustworthy is known yet (no confirmation, corrupt state, clock moved back). */
  | "unverified";

export interface ProEntitlement {
  readonly pro: boolean;
  readonly reason: ProEntitlementReason;
  /** The confirmed paid period's end, when the account service named one. */
  readonly validUntil: string | null;
}

export interface ProEntitlementSource {
  current(): ProEntitlement;
  /** Identifies private local data. Never sent to clients. */
  identity?(): { apiIssuer: string; userId: string; organizationId: string | null } | null;
  refresh(): Promise<void>;
  /** The local session is gone: lock now, before the refresh confirms it. */
  signedOut(): void;
  /** A billing status the app read elsewhere (Settings); never grants on its own. */
  observe(status: AccountBillingStatus): void;
  /** Resolves once a billing read already in flight has settled; never starts one. */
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

/** Fires when the monitor's decision may have changed; readers re-read `current()`. */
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
    } catch {
      // A reader's failure must not stop the others from hearing the change.
    }
  }
}

/** Waits for a billing read already in flight, if any; never starts one and never rejects. */
export async function settledProEntitlement(): Promise<void> {
  try {
    await source?.settled?.();
  } catch {
    // The last decision stands.
  }
}

/** Never throws: signing in or out must not fail because the monitor is unavailable. */
export function nudgeProEntitlement(options?: { readonly signedOut?: boolean }): void {
  try {
    if (options?.signedOut) source?.signedOut();
    void source?.refresh().catch(() => undefined);
  } catch {
    // The monitor's next poll recovers.
  }
}

export function observeAccountBillingStatus(status: AccountBillingStatus): void {
  try {
    source?.observe(status);
  } catch {
    // An observation is only a hint to refresh sooner.
  }
}
