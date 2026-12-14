/**
 * The `synara_browser_*` tool family: agent tools that drive the person's own browser
 * through the Synara Browser extension. Names live here so the agent gateway,
 * the desktop pipe and the host can agree without importing across apps.
 */
export const BROWSER_EXTENSION_TOOL_NAMES = [
  "synara_browser_status",
  "synara_browser_open",
  "synara_browser_navigate",
  "synara_browser_back",
  "synara_browser_forward",
  "synara_browser_reload",
  "synara_browser_read",
  "synara_browser_network",
  "synara_browser_hover",
  "synara_browser_scroll",
  "synara_browser_select",
  "synara_browser_press",
  "synara_browser_wait",
  "synara_browser_drag",
  "synara_browser_click",
  "synara_browser_type",
  "synara_browser_upload_file",
  "synara_browser_screenshot",
  "synara_browser_handoff",
  "synara_browser_close",
] as const;

export type BrowserExtensionToolName = (typeof BROWSER_EXTENSION_TOOL_NAMES)[number];

export const BROWSER_EXTENSION_KEYS = {
  Enter: 13,
  Escape: 27,
  Space: 32,
  End: 35,
  Home: 36,
  ArrowLeft: 37,
  ArrowUp: 38,
  ArrowRight: 39,
  ArrowDown: 40,
} as const;

export function isBrowserExtensionToolName(value: unknown): value is BrowserExtensionToolName {
  return (
    typeof value === "string" && (BROWSER_EXTENSION_TOOL_NAMES as readonly string[]).includes(value)
  );
}
