/**
 * The `browser_ext_*` tool family: agent tools that drive the person's own browser
 * through the Synara Browser extension. Namenames live here so the agent gateway,
 * the desktop pipe and the host can agree without importing across apps.
 */
export const BROWSER_EXTENSION_TOOL_NAMES = [
  "browser_ext_status",
  "browser_ext_open",
  "browser_ext_navigate",
  "browser_ext_back",
  "browser_ext_forward",
  "browser_ext_reload",
  "browser_ext_read",
  "browser_ext_click",
  "browser_ext_type",
  "browser_ext_screenshot",
  "browser_ext_handoff",
  "browser_ext_close",
] as const;

export type BrowserExtensionToolName = (typeof BROWSER_EXTENSION_TOOL_NAMES)[number];

export function isBrowserExtensionToolName(value: unknown): value is BrowserExtensionToolName {
  return (
    typeof value === "string" && (BROWSER_EXTENSION_TOOL_NAMES as readonly string[]).includes(value)
  );
}
