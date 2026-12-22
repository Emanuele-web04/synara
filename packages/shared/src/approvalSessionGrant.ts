import type { ProviderRequestKind } from "@synara/contracts";

/** Tool and permission-profile grants never widen the session: the provider remembers them, and widening would un-supervise unseen actions. */
export function approvalSessionGrantWidensSessionPolicy(
  requestKind: ProviderRequestKind | undefined,
): boolean {
  switch (requestKind) {
    case "command":
    case "file-read":
    case "file-change":
      return true;
    case "permissions":
    case "tool":
      return false;
    case undefined:
      return true;
  }
}
