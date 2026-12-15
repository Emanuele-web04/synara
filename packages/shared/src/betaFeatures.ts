import {
  SYNARA_CANARY_BUNDLE_ID,
  SYNARA_CUA_BUNDLE_ID,
  SYNARA_DEVELOPMENT_BUNDLE_ID,
  SYNARA_PRODUCTION_BUNDLE_ID,
  SYNARA_REMOTE_BUNDLE_ID,
  type SynaraDesktopFlavor,
} from "@synara/shared/desktopIdentity";

export type BetaOnlyFeature = string;

export const GROUPS_BETA_FEATURE = "groups";

export const INBOX_BETA_FEATURE = "inbox";

export const ACCOUNT_INBOX_BETA_FEATURE = "accountInbox";

export const AUDIO_TRAIL_BETA_FEATURE = "audio-trail";

export const PULL_REQUEST_AUTO_FIX_BETA_FEATURE = "pull-request-auto-fix";

export const INLINE_VISUALS_BETA_FEATURE = "inline-visuals";

export const MCP_CONNECTORS_BETA_FEATURE = "mcp-connectors";

export const NATIVE_EDITOR_BETA_FEATURE = "native-editor";

/** Not Beta-only: the server's own gate requires Synara Alto on every host but the Beta, Canary and Dev flavors. */
export const MATES_BETA_FEATURE = "mates";

/** Not a flavor gate: the server unlocks it per signed-in account with Synara Pro. */
export const DESIGN_CANVAS_BETA_FEATURE = "design-canvas";

export const SSH_HOSTS_BETA_FEATURE = "ssh-hosts";

/** Not Beta-only: the server requires Synara Alto on every host but the Beta, Canary and Dev flavors. */
export const CHAT_RECAPS_BETA_FEATURE = "chat-recaps";

export const BETA_ONLY_FEATURES: readonly BetaOnlyFeature[] = [];

export function isBetaFeatureEnabled(
  feature: BetaOnlyFeature,
  flavor: SynaraDesktopFlavor | "unknown",
): boolean {
  return !BETA_ONLY_FEATURES.includes(feature) || flavor !== "production";
}

export function desktopFlavorFromBundleId(
  bundleId: string | undefined,
): SynaraDesktopFlavor | "unknown" {
  switch (bundleId?.trim()) {
    case SYNARA_PRODUCTION_BUNDLE_ID:
      return "production";
    case SYNARA_DEVELOPMENT_BUNDLE_ID:
      return "development";
    case SYNARA_CANARY_BUNDLE_ID:
      return "canary";
    case SYNARA_CUA_BUNDLE_ID:
      return "cua";
    case SYNARA_REMOTE_BUNDLE_ID:
      return "remote";
    default:
      return "unknown";
  }
}

export function desktopFlavorFromProtocol(
  protocol: string | undefined,
  isDevBuild: boolean,
): SynaraDesktopFlavor | "unknown" {
  switch (protocol) {
    case "synara-remote:":
      return "remote";
    case "synara-canary:":
      return "canary";
    case "synara-cua:":
      return "cua";
    case "synara:":
      return isDevBuild ? "development" : "production";
    default:
      return "unknown";
  }
}

export const HOST_SECRETS_SYNC_ENABLED = false;
