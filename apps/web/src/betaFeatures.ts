// FILE: betaFeatures.ts
// Purpose: The web app's read of the shared pre-release-only feature list.
// Layer: Route/UI support
// Exports: isBetaFeatureOn, visibleProviderDescriptors, VISIBLE_PROVIDER_DESCRIPTORS

import {
  ACCOUNT_INBOX_BETA_FEATURE,
  CHAT_RECAPS_BETA_FEATURE,
  desktopFlavorFromProtocol,
  GROUPS_BETA_FEATURE,
  INBOX_BETA_FEATURE,
  INLINE_VISUALS_BETA_FEATURE,
  isBetaFeatureEnabled,
  MCP_CONNECTORS_BETA_FEATURE,
  NATIVE_EDITOR_BETA_FEATURE,
  PULL_REQUEST_AUTO_FIX_BETA_FEATURE,
  MATES_BETA_FEATURE,
  TASKS_LIST_VIEW_BETA_FEATURE,
} from "@synara/shared/betaFeatures";
import { PROVIDER_DESCRIPTORS } from "@synara/shared/providerMetadata";

// The desktop serves the app from its own scheme, so the protocol names the
// host flavor (branding.ts uses the same signal for display names). A dev
// build serves `synara:` too, so import.meta.env.DEV disambiguates it. SSR and
// tests have no window and resolve to "unknown", which keeps pre-release-only
// features on — the server gate is the authoritative one.
const DESKTOP_FLAVOR = desktopFlavorFromProtocol(
  typeof window === "undefined" ? undefined : window.location?.protocol,
  import.meta.env.DEV,
);

export const isBetaFeatureOn = (feature: string): boolean =>
  isBetaFeatureEnabled(feature, DESKTOP_FLAVOR);

/**
 * Hubs is available in all builds. The shared feature policy also controls
 * server APIs, background work, and whether saved hub folders act as containers.
 */
export const GROUPS_ON = isBetaFeatureOn(GROUPS_BETA_FEATURE);

/**
 * Mates are available with a Beta label; the server requires Synara Alto on
 * Stable. Mates run on the Hubs engine and sit next to Hubs: a mate is a Hub that only the Mates
 * page lists (see mates/mateHubs.ts).
 */
export const MATES_ON = isBetaFeatureOn(MATES_BETA_FEATURE);

/**
 * Inbox is available in all builds. Tasks within it retain their separate gate.
 */
export const INBOX_ON = isBetaFeatureOn(INBOX_BETA_FEATURE);

/**
 * Inbox chat recaps are available with a Beta label: the short recap the
 * server writes when a chat's turn ends and the Inbox chat (/inbox/chat) where they arrive as
 * messages. Like Mates, Stable requires Synara Alto; the server enforces it and the web opens
 * the Inbox page instead (see chatRecapsStore.inboxChatOpens).
 */
export const CHAT_RECAPS_ON = isBetaFeatureOn(CHAT_RECAPS_BETA_FEATURE) && INBOX_ON;

/**
 * The Tasks list view (grouping, filters, keyboard, bulk edits): pre-release builds only, and
 * there only once turned on in Settings (`tasksListView`). Stable ignores a stored `true`.
 */
export const TASKS_LIST_VIEW_ON = isBetaFeatureOn(TASKS_LIST_VIEW_BETA_FEATURE);

/** Account-saved Inbox history is available in all builds. */
export const ACCOUNT_INBOX_ON = isBetaFeatureOn(ACCOUNT_INBOX_BETA_FEATURE);

/**
 * Auto-fix CI is available in all builds; watching a PR remains opt-in.
 */
export const PULL_REQUEST_AUTO_FIX_ON = isBetaFeatureOn(PULL_REQUEST_AUTO_FIX_BETA_FEATURE);

/**
 * Inline visuals are available in all builds. HTML keeps the same
 * sandbox and desktop-only execution boundary; component specs also work on the web.
 */
export const INLINE_VISUALS_ON = isBetaFeatureOn(INLINE_VISUALS_BETA_FEATURE);

/**
 * Connectors are available in all builds, including Settings and `@`
 * mentions for provider sessions that support them.
 */
export const MCP_CONNECTORS_ON = isBetaFeatureOn(MCP_CONNECTORS_BETA_FEATURE);

/** The native Code OSS engine is enabled in all builds; Pierre remains the gated alternative. */
export type CodeEditorEngine = "native" | "pierre";

export function codeEditorEngine(
  isOn: (feature: string) => boolean = isBetaFeatureOn,
): CodeEditorEngine {
  return isOn(NATIVE_EDITOR_BETA_FEATURE) ? "native" : "pierre";
}

/**
 * All builds use the same native editing engine, language-service and
 * debugger controls. The server applies the same shared availability policy.
 */
export const CODE_EDITOR_ENGINE = codeEditorEngine();
export const NATIVE_EDITOR_ON = CODE_EDITOR_ENGINE === "native";

/**
 * Provider descriptors with pre-release-only providers removed on Stable. A
 * provider's feature key is its ProviderKind, so an unlisted kind is always
 * visible. Selectable lists (pickers, settings, onboarding) consume this;
 * display-only rendering of existing threads keeps PROVIDER_DESCRIPTORS.
 */
export function visibleProviderDescriptors(
  isOn: (feature: string) => boolean = isBetaFeatureOn,
): (typeof PROVIDER_DESCRIPTORS)[number][] {
  return PROVIDER_DESCRIPTORS.filter((d) => isOn(d.kind));
}

export const VISIBLE_PROVIDER_DESCRIPTORS = visibleProviderDescriptors();
