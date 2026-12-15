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
  "synara_browser_recording",
  "synara_browser_pdf",
  "synara_browser_eval",
  "synara_browser_webmcp",
  "synara_browser_console",
  "synara_browser_demonstrate",
  "synara_browser_emulate",
  "synara_browser_dialog",
  "synara_browser_popup",
  "synara_browser_screenshot_diff",
  "synara_browser_close_group",
  "synara_browser_fill",
  "synara_browser_execute",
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
  Backspace: 8,
  Delete: 46,
  Tab: 9,
  PageUp: 33,
  PageDown: 34,
} as const;

export const BROWSER_BATCH_ACTIONS: readonly string[] = [
  "read",
  "wait",
  "click",
  "type",
  "scroll",
  "select",
  "hover",
  "press",
  "drag",
];

export const BROWSER_EXTENSION_CHORDS = [
  "Shift+Enter",
  "Control+Enter",
  "Meta+Enter",
  "Shift+Tab",
  "Shift+ArrowLeft",
  "Shift+ArrowRight",
  "Shift+ArrowUp",
  "Shift+ArrowDown",
  "Shift+Home",
  "Shift+End",
] as const;

export function isBrowserExtensionToolName(value: unknown): value is BrowserExtensionToolName {
  return (
    typeof value === "string" && (BROWSER_EXTENSION_TOOL_NAMES as readonly string[]).includes(value)
  );
}

const REDACTED = "redacted";
// A value longer than this is far more likely to be a credential than content.
const LONG_VALUE = 32;
const TOKEN_KEY =
  /(?:^|[_.-])(?:access|accessToken|apiKey|auth|authorization|authToken|bearer|clientSecret|csrf|idToken|refreshToken|sessionId|sso|ticket|verificationCode|xsrf|code|id|jwt|key|nonce|otp|pass|password|secret|session|sig|signature|token)(?:$|[_.-])/i;

/** Safe display form for page addresses, link targets and network summaries.
 * Use the original URL only inside the browser for site checks and navigation. */
export function redactBrowserExtensionUrl(raw: string): string {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return REDACTED;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return REDACTED;
  parsed.username = "";
  parsed.password = "";
  // Iterate over a copy because set() removes duplicates from the live iterator.
  for (const [key, value] of new URLSearchParams(parsed.searchParams)) {
    if (TOKEN_KEY.test(key) || value.length >= LONG_VALUE) parsed.searchParams.set(key, REDACTED);
  }
  parsed.hash = "";
  return parsed.toString();
}
