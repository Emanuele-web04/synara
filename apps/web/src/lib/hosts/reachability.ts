import type { TransportKind } from "@synara/shared/transportRace";

/** No presence store, so each state describes the last attempt; unknown is real because an unprobed host has not failed. */
export type HostReachability =
  | { readonly state: "unknown" }
  | { readonly state: "probing" }
  | { readonly state: "reachable"; readonly transport: TransportKind; readonly at: number }
  | { readonly state: "unreachable"; readonly at: number }
  | { readonly state: "no-answer"; readonly at: number }
  | { readonly state: "no-route"; readonly at: number };

export const TRANSPORT_LABELS: Record<TransportKind, string> = {
  cloudflare: "Cloudflare",
  loopback: "this machine",
  lan: "local network",
  tailscale: "Tailscale",
  ssh: "SSH",
  relay: "relay",
};

/** Text, not a dot: the palette has no success token and a green light would claim live presence the architecture lacks. */
export function reachabilityLabel(reachability: HostReachability): string {
  switch (reachability.state) {
    case "unknown":
      return "Not checked yet";
    case "probing":
      return "Checking…";
    case "reachable":
      return `Reachable over ${TRANSPORT_LABELS[reachability.transport]}`;
    case "unreachable":
      return "Did not answer";
    case "no-answer":
      return "No response — check your network";
    case "no-route":
      return "No known address";
  }
}

export function reachabilityToneClassName(reachability: HostReachability): string {
  return reachability.state === "reachable" ? "text-foreground" : "text-muted-foreground";
}
