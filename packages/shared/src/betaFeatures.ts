import {
  SYNARA_CANARY_BUNDLE_ID,
  SYNARA_CUA_BUNDLE_ID,
  SYNARA_DEVELOPMENT_BUNDLE_ID,
  SYNARA_PRODUCTION_BUNDLE_ID,
  SYNARA_REMOTE_BUNDLE_ID,
  type SynaraDesktopFlavor,
} from "@synara/shared/desktopIdentity";

/**
 * Features that ship only in non-Stable builds. Keep a feature out of Stable
 * by adding its key here; promote it by deleting the entry. A provider's key
 * is its ProviderKind. "groups" is Groups (below).
 */
export type BetaOnlyFeature = string;

export const GROUPS_BETA_FEATURE = "groups";

export const INBOX_BETA_FEATURE = "inbox";

export const ACCOUNT_INBOX_BETA_FEATURE = "accountInbox";

export const AUDIO_TRAIL_BETA_FEATURE = "audio-trail";

export const PULL_REQUEST_AUTO_FIX_BETA_FEATURE = "pull-request-auto-fix";

export const INLINE_VISUALS_BETA_FEATURE = "inline-visuals";

export const MCP_CONNECTORS_BETA_FEATURE = "mcp-connectors";

export const NATIVE_EDITOR_BETA_FEATURE = "native-editor";

/**
 * SynMate (Stable and Beta): mates built on Hubs, the main SynMate that routes work between them,
 * delegations, mate cards and the merge proof. Not Beta-only: the server's own gate
 * (apps/server/src/mates/matesGate.ts) requires Synara Alto on every host but the Beta, Canary
 * and Dev flavors. See docs/mates.md.
 */
export const MATES_BETA_FEATURE = "mates";

/**
 * Canvas (Stable and Beta): the design canvas destination, its chat cards and side pane, the
 * `canvas.*` RPCs, the `synara_*canvas*` agent tools and the per-turn canvas context. Not a
 * flavor gate: the server unlocks it per signed-in account with Synara Pro (see
 * `apps/server/src/designCanvasAccess.ts`).
 */
export const DESIGN_CANVAS_BETA_FEATURE = "design-canvas";

export const SSH_HOSTS_BETA_FEATURE = "ssh-hosts";

/**
 * Inbox chat recaps (Stable and Beta, with a Beta label): the short AI recap the server writes
 * when a chat's turn ends, its `inbox_chat_recaps` table, the `inbox.recaps.*` RPCs and the Inbox
 * chat where they arrive as messages. Not Beta-only: like Mates, the server requires Synara Alto
 * on every host but Beta, Canary and Dev (apps/server/src/mates/matesGate.ts).
 */
export const CHAT_RECAPS_BETA_FEATURE = "chat-recaps";

export const BETA_ONLY_FEATURES: readonly BetaOnlyFeature[] = [];

/**
 * Whether a listed pre-release feature is on for this host. Only the Stable
 * (production) desktop build turns them off: Remote, Cua, Canary, development
 * and non-desktop hosts (flavor "unknown") keep them.
 */
export function isBetaFeatureEnabled(
  feature: BetaOnlyFeature,
  flavor: SynaraDesktopFlavor | "unknown",
): boolean {
  return !BETA_ONLY_FEATURES.includes(feature) || flavor !== "production";
}

/** Maps a desktop bundle id to its flavor; blank or unrecognized -> "unknown". */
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

/**
 * Maps the web app's own URL scheme to the hosting desktop's flavor. A Stable
 * build serves `synara:` pages; a development build serves the same scheme, so
 * the caller passes whether this is a dev build. Anything else (http, missing
 * window) is "unknown".
 */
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

/** Deferred features retain their data but have no active consumers. */
export const HOST_SECRETS_SYNC_ENABLED = false;
