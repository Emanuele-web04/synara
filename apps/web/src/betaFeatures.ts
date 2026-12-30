import {
  ACCOUNT_INBOX_BETA_FEATURE,
  CHAT_RECAPS_BETA_FEATURE,
  desktopFlavorFromProtocol,
  GROUPS_BETA_FEATURE,
  INBOX_BETA_FEATURE,
  INFINITY_BETA_FEATURE,
  INLINE_VISUALS_BETA_FEATURE,
  isBetaFeatureEnabled,
  MCP_CONNECTORS_BETA_FEATURE,
  NATIVE_EDITOR_BETA_FEATURE,
  PULL_REQUEST_AUTO_FIX_BETA_FEATURE,
  MATES_BETA_FEATURE,
  QUICK_CHAT_BETA_FEATURE,
  SWARMS_BETA_FEATURE,
  TASKS_LIST_VIEW_BETA_FEATURE,
} from "@synara/shared/betaFeatures";
import { PROVIDER_DESCRIPTORS } from "@synara/shared/providerMetadata";

// Dev builds serve `synara:` too, hence the DEV check; SSR and tests resolve to "unknown", keeping features on (server gate is authoritative).
const DESKTOP_FLAVOR = desktopFlavorFromProtocol(
  typeof window === "undefined" ? undefined : window.location?.protocol,
  import.meta.env.DEV,
);

export const isBetaFeatureOn = (feature: string): boolean =>
  isBetaFeatureEnabled(feature, DESKTOP_FLAVOR);

export const GROUPS_ON = isBetaFeatureOn(GROUPS_BETA_FEATURE);

export const SWARMS_ON = isBetaFeatureOn(SWARMS_BETA_FEATURE);

export const MATES_ON = isBetaFeatureOn(MATES_BETA_FEATURE);

export const INBOX_ON = isBetaFeatureOn(INBOX_BETA_FEATURE);

export const CHAT_RECAPS_ON = isBetaFeatureOn(CHAT_RECAPS_BETA_FEATURE) && INBOX_ON;

/**
 * Synara Infinity is available in all builds, with a Beta label. Gated off, every entry point
 * goes (rail item, route, thread menu row) and the persisted layout is never hydrated, so it
 * stays untouched.
 */
export const INFINITY_ON = isBetaFeatureOn(INFINITY_BETA_FEATURE);

/**
 * The Tasks list view (grouping, filters, keyboard, bulk edits): pre-release builds only, and
 * there only once turned on in Settings (`tasksListView`). Stable ignores a stored `true`.
 */
export const TASKS_LIST_VIEW_ON = isBetaFeatureOn(TASKS_LIST_VIEW_BETA_FEATURE);

/** Account-saved Inbox history is available in all builds. */
export const ACCOUNT_INBOX_ON = isBetaFeatureOn(ACCOUNT_INBOX_BETA_FEATURE);

export const PULL_REQUEST_AUTO_FIX_ON = isBetaFeatureOn(PULL_REQUEST_AUTO_FIX_BETA_FEATURE);

export const INLINE_VISUALS_ON = isBetaFeatureOn(INLINE_VISUALS_BETA_FEATURE);

export const MCP_CONNECTORS_ON = isBetaFeatureOn(MCP_CONNECTORS_BETA_FEATURE);

/**
 * The global quick chat shortcut is in every flavor (macOS). The desktop main process is
 * the authoritative gate: off macOS it registers no shortcut and opens no window.
 */
export const QUICK_CHAT_ON = isBetaFeatureOn(QUICK_CHAT_BETA_FEATURE);

/** The native Code OSS engine is enabled in all builds; Pierre remains the gated alternative. */
export type CodeEditorEngine = "native" | "pierre";

export function codeEditorEngine(
  isOn: (feature: string) => boolean = isBetaFeatureOn,
): CodeEditorEngine {
  return isOn(NATIVE_EDITOR_BETA_FEATURE) ? "native" : "pierre";
}

export const CODE_EDITOR_ENGINE = codeEditorEngine();
export const NATIVE_EDITOR_ON = CODE_EDITOR_ENGINE === "native";

export function visibleProviderDescriptors(
  isOn: (feature: string) => boolean = isBetaFeatureOn,
): (typeof PROVIDER_DESCRIPTORS)[number][] {
  return PROVIDER_DESCRIPTORS.filter((d) => isOn(d.kind));
}

export const VISIBLE_PROVIDER_DESCRIPTORS = visibleProviderDescriptors();
