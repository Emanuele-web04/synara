// FILE: mateEngines.ts
// Purpose: Which providers a new mate can start on, best first (SynMate, Beta).
// Layer: Pure mate engine policy
// Exports: STRONG_MATE_PROVIDERS, rankMateProviders

import { DEFAULT_MODEL_BY_PROVIDER, type ProviderKind } from "@synara/contracts";

/** Providers SynMate prefers for its own chat, in order. */
export const STRONG_MATE_PROVIDERS: readonly ProviderKind[] = ["codex", "claudeAgent"];

/**
 * The providers a mate can start on, best first: the strong providers, then every other enabled
 * provider that has a default model and that health reports available. Without that tail, a
 * computer with neither Codex nor Claude could not set up SynMate at all. An unknown status counts
 * as available only for the strong providers, as it always has; a fallback must be known to run.
 */
export function rankMateProviders(input: {
  readonly isEnabled: (provider: ProviderKind) => boolean;
  readonly statuses: ReadonlyArray<{
    readonly provider: string;
    readonly available: boolean;
    readonly authStatus?: "authenticated" | "unauthenticated" | "unknown" | undefined;
  }>;
}): ProviderKind[] {
  const status = (provider: ProviderKind) =>
    input.statuses.find((entry) => entry.provider === provider);
  // A provider known to be signed out can never run a mate turn: ranking it first would
  // saddle a fresh install with an orchestrator that fails on its very first message.
  // Fallbacks never benefit from a missing probe: an unprobed provider is not known to
  // run, so only a healthy, not-signed-out status qualifies it.
  const runnable = (provider: ProviderKind) => {
    const health = status(provider);
    if (!input.isEnabled(provider) || health === undefined) return false;
    return health.available && health.authStatus !== "unauthenticated";
  };
  // Verified sign-in first within each tier: an unknown-auth engine is a fallback, never
  // the default when something authenticated can run instead.
  const verifiedFirst = (providers: readonly ProviderKind[]) =>
    providers.toSorted((left, right) => {
      const auth = (provider: ProviderKind) => status(provider)?.authStatus === "authenticated";
      return Number(auth(right)) - Number(auth(left));
    });
  const strong = STRONG_MATE_PROVIDERS.filter((provider) => {
    const health = status(provider);
    // Unknown health for a strong provider keeps the historical benefit of the doubt,
    // except a definitive signed-out answer, which always disqualifies.
    return (
      input.isEnabled(provider) &&
      (health === undefined || (health.available && health.authStatus !== "unauthenticated"))
    );
  });
  const fallbacks = (Object.keys(DEFAULT_MODEL_BY_PROVIDER) as ProviderKind[]).filter(
    (provider) => !STRONG_MATE_PROVIDERS.includes(provider) && runnable(provider),
  );
  return [...verifiedFirst(strong), ...verifiedFirst(fallbacks)];
}
