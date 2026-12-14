// FILE: matesGate.ts
// Purpose: The server's authoritative gate for Mates and Inbox chat recaps. Every host requires
//          Synara Alto (Pro) except the Canary and Dev desktop flavors, which name
//          themselves explicitly. A host with no desktop flavor (the npx CLI, a headless server)
//          or any other flavor requires Alto. Alto is the shared Synara Pro decision
//          (proEntitlement.ts, the one the design canvas reads): a confirmed subscription stays
//          through an Account API outage until its paid period ends plus the offline grace, and
//          signing out locks at once.
// Layer: Runtime gate
// Exports: MATES_UNAVAILABLE_MESSAGE, MATES_SUBSCRIPTION_REQUIRED_MESSAGE, isServerMatesEnabled,
//          requiresServerAlto, checkServerAltoAccess, onServerAltoAccessRevoked

import { MATES_BETA_FEATURE } from "@synara/shared/betaFeatures";

import { SERVER_DESKTOP_FLAVOR, isServerBetaFeatureEnabled } from "../betaFeatureGate";
import { isServerGroupsEnabled } from "../projectAgent/groupsBetaGate";
import {
  type ProEntitlementReason,
  currentProEntitlement,
  onProEntitlementChange,
  settledProEntitlement,
} from "../proEntitlementRegistry";

export type AltoDecision = ProEntitlementReason | "pending";

export const MATES_UNAVAILABLE_MESSAGE = "Mates aren't available on this host.";
export const MATES_SUBSCRIPTION_REQUIRED_MESSAGE =
  "Mates require an active Synara Alto (Pro) subscription.";

/** Mates run on Hubs, so they need both their own gate and the Hubs gate. */
export const isServerMatesEnabled = (): boolean =>
  isServerBetaFeatureEnabled(MATES_BETA_FEATURE) && isServerGroupsEnabled();

/**
 * The flavors where Mates and chat recaps are free. Everything else, "unknown" included, requires
 * Alto: a host opts out only by naming one of these (the dev runner and the scenario harness use
 * the Dev flavor), never by leaving the flavor unset.
 */
const ALTO_FREE_FLAVORS: ReadonlySet<string> = new Set(["canary", "development"]);

/** Whether this host enforces Synara Alto (Pro) server-side; fails closed for unknown hosts. */
export const requiresServerAlto = (): boolean => !ALTO_FREE_FLAVORS.has(SERVER_DESKTOP_FLAVOR);

/** How long a check waits for a billing read already in flight before answering. */
const ALTO_SETTLE_TIMEOUT_MS = 10_000;

/**
 * Whether this host holds Alto right now, as the shared Pro monitor decides. Waits (bounded) for
 * a billing read already in flight, so a status the app just read (a checkout, a cancellation)
 * reaches the very next request; never starts a read itself, so a check costs the Account API
 * nothing. With no monitor registered (a test layer, a CLI command) the answer is no.
 */
export async function checkServerAltoDecision(): Promise<AltoDecision> {
  // A confirmed Pro grant already covers this request; do not block startup or
  // turns up to 10s waiting on a background refresh. Any revocation propagates
  // immediately via `onServerAltoAccessRevoked`.
  const initial = currentProEntitlement();
  if (initial.pro) {
    return initial.reason;
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  const settled = await Promise.race([
    settledProEntitlement().then(() => true),
    new Promise<boolean>((resolve) => {
      timer = setTimeout(() => resolve(false), ALTO_SETTLE_TIMEOUT_MS);
      timer.unref?.();
    }),
  ]);
  clearTimeout(timer);
  const current = currentProEntitlement();
  return settled || current.pro ? current.reason : "pending";
}

export async function checkServerAltoAccess(): Promise<boolean> {
  return (await checkServerAltoDecision()) === "pro";
}

// Only a verified absence of a plan should invite the user to buy one.
export function altoRefusal(
  requiredMessage: string,
  reason: AltoDecision = currentProEntitlement().reason,
) {
  switch (reason) {
    case "not-subscribed":
      return { code: "subscription-required", message: requiredMessage } as const;
    case "signed-out":
      return { code: "sign-in-required", message: "Sign in to Synara on this computer." } as const;
    case "pending":
      return { code: "billing-pending", message: "Checking access on this computer." } as const;
    default:
      return {
        code: "billing-unavailable",
        message: "This computer could not verify access. Try again shortly.",
      } as const;
  }
}

/**
 * Calls `listener` whenever the shared Pro decision changes and is locked: sign-out, a billing
 * read that finds no subscription, or a confirmation past its paid period and grace. Open Mates
 * and chat recap streams use it to end. Returns the unsubscribe.
 */
export function onServerAltoAccessRevoked(listener: () => void): () => void {
  return onProEntitlementChange(() => {
    if (!currentProEntitlement().pro) listener();
  });
}
