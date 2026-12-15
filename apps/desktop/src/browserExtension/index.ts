// FILE: browserExtension/index.ts
// Purpose: Public surface of the Synara Browser relay inside the desktop app.
// Layer: Desktop browser extension relay

export { BrowserExtensionController, BrowserExtensionError } from "./controller.ts";
export type {
  AgentTab,
  BrowserExtensionContext,
  BrowserExtensionErrorCode,
  TabSummary,
} from "./controller.ts";
export { BrowserExtensionRelay, RELAY_NAME, defaultRelayPort, relayPaths } from "./relay.ts";
export type {
  BrowserExtensionRelayOptions,
  RelayAuditEntry,
  RelayBrowserStatus,
  RelayStatus,
} from "./relay.ts";
export type { BrowserExtensionSettings } from "./settings.ts";
export { DEFAULT_SETTINGS } from "./settings.ts";
export {
  DEFAULT_RELAY_PORT,
  EXTENSION_PATH,
  EXTENSION_PROTOCOL_VERSION,
  VERSION_PATH,
} from "./wire.ts";
