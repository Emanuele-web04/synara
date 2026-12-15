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

export const isServerMatesEnabled = (): boolean =>
  isServerBetaFeatureEnabled(MATES_BETA_FEATURE) && isServerGroupsEnabled();

/** A host opts out of Alto only by naming one of these flavors; an unset or unknown flavor requires Alto. */
const ALTO_FREE_FLAVORS: ReadonlySet<string> = new Set(["canary", "development"]);

export const requiresServerAlto = (): boolean => !ALTO_FREE_FLAVORS.has(SERVER_DESKTOP_FLAVOR);

const ALTO_SETTLE_TIMEOUT_MS = 10_000;

export async function checkServerAltoDecision(): Promise<AltoDecision> {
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

export function onServerAltoAccessRevoked(listener: () => void): () => void {
  return onProEntitlementChange(() => {
    if (!currentProEntitlement().pro) listener();
  });
}
