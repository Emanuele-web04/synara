import type { ProviderKind, ServerProviderUsageSnapshot } from "@synara/contracts";
import { PROVIDER_DESCRIPTORS, PROVIDER_DESCRIPTOR_BY_KIND } from "./providerMetadata";

export const PROVIDER_USAGE_PROVIDERS: ReadonlyArray<ProviderKind> = PROVIDER_DESCRIPTORS.flatMap(
  (descriptor) => (descriptor.usage ? [descriptor.kind] : []),
);

// Provider ids cross the WebSocket as plain strings (rate-limit event payloads), so the
// lookup helpers accept any string and resolve against the typed metadata table at runtime.
function lookupMeta(provider: string | null | undefined) {
  if (!provider) {
    return undefined;
  }
  const descriptor = PROVIDER_DESCRIPTOR_BY_KIND[provider as ProviderKind];
  return descriptor?.usage ? descriptor : undefined;
}

/** Panel title like "Codex usage"; falls back to a generic label for unknown providers. */
export function providerUsageLabel(provider: string | null | undefined): string {
  const meta = lookupMeta(provider);
  return meta ? `${meta.displayName} usage` : "Usage";
}

export function providerUsageDisplayName(provider: string | null | undefined): string {
  return lookupMeta(provider)?.displayName ?? "Provider";
}

export function providerUsageLearnMoreHref(provider: string | null | undefined): string | null {
  return lookupMeta(provider)?.usage?.learnMoreHref ?? null;
}

/** Detail sentence shown when usage can't be read because the credential is missing/expired. */
export function providerUsageNeedsAuthDetail(provider: string | null | undefined): string {
  const meta = lookupMeta(provider);
  if (!meta) {
    return "Sign in with the provider CLI to see usage.";
  }
  return `Sign in with \`${meta.usage!.signInCommand}\` to see usage.`;
}

/**
 * Settings shows every usage-capable provider when none are signed in, so the
 * panel can still explain how to connect. Once any provider has credentials,
 * only those connected snapshots stay visible.
 */
export function selectVisibleProviderUsageSnapshots(
  snapshots: ReadonlyArray<ServerProviderUsageSnapshot>,
): ReadonlyArray<ServerProviderUsageSnapshot> {
  const ordered = PROVIDER_USAGE_PROVIDERS.flatMap((provider) =>
    snapshots.filter((snapshot) => snapshot.provider === provider),
  );
  const connected = ordered.filter((snapshot) => (snapshot.status ?? "ok") !== "needs-auth");
  return connected.length > 0 ? connected : ordered;
}
