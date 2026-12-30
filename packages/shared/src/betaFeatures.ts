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

/**
 * Notch island (all builds, macOS): agent status at the MacBook notch (or a
 * top-center pill on other displays), drawn by the AppSnap helper's
 * `--island` mode. Desktop main is the gate; the island itself needs Synara Alto.
 */
export const NOTCH_ISLAND_BETA_FEATURE = "notch-island";

/**
 * Canvas (Stable and Beta): the design canvas destination, its chat cards and side pane, the
 * `canvas.*` RPCs, the `synara_*canvas*` agent tools and the per-turn canvas context. Not a
 * flavor gate: the server unlocks it per signed-in account with Synara Pro (see
 * `apps/server/src/designCanvasAccess.ts`).
 */
export const DESIGN_CANVAS_BETA_FEATURE = "design-canvas";

export const SSH_HOSTS_BETA_FEATURE = "ssh-hosts";

/** Not Beta-only: the server requires Synara Alto on every host but the Beta, Canary and Dev flavors. */
export const CHAT_RECAPS_BETA_FEATURE = "chat-recaps";

/**
 * Quick chat (Stable and pre-release, macOS): the floating prompt window the
 * `quickChat.toggle` global shortcut opens from any app, and the mini chat window it
 * turns into. Not listed below and tied to no plan. The desktop main process is the
 * gate: it is the only place a global shortcut can be registered or either window
 * created (see `@synara/shared/quickChat`).
 */
export const QUICK_CHAT_BETA_FEATURE = "quick-chat";

/**
 * Synara Infinity (all builds, with a Beta label): chat threads as panes on a zoomable canvas,
 * grouped into desktops. Client-only in version 1 (no RPCs and no server state), so its web
 * gate (INFINITY_ON) is the whole gate if it is ever listed below: the rail entry, the
 * `/infinity` route and the "Open in Infinity" menu row go, and the persisted layout is left
 * untouched (never read, never rewritten).
 */
export const INFINITY_BETA_FEATURE = "infinity";

/** Not Beta-only: swarms ship in every flavor with a Beta label. */
export const SWARMS_BETA_FEATURE = "swarms";

/**
 * Tasks list view (pre-release builds, off until turned on in Settings): grouping, filter chips,
 * keyboard moves and bulk edits on the Tasks list, and the status and labels they organize. The
 * to-do service refuses those two fields on Stable, and the agent's to-do tools don't offer them.
 */
export const TASKS_LIST_VIEW_BETA_FEATURE = "tasks-list-view";

export const BETA_ONLY_FEATURES: readonly BetaOnlyFeature[] = [TASKS_LIST_VIEW_BETA_FEATURE];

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
