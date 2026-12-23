import type { ProviderAdapterRequestError } from "./Errors.ts";

const BYPASS_DISABLED =
  "Cannot set permission mode to bypassPermissions because it is disabled by settings or configuration";

// Claude applies this control before either a turn or a steer enters the prompt queue.
export function isClaudeBypassRejection(error: ProviderAdapterRequestError): boolean {
  return (
    error.provider === "claudeAgent" &&
    error.method === "turn/setPermissionMode" &&
    error.detail === BYPASS_DISABLED
  );
}

export function isLegacyClaudeBypassRejection(detail: string | null): boolean {
  if (!detail) return false;
  const [message, ...trace] = detail.split(/\r?\n/u);
  return (
    message ===
      `Error: Provider adapter request failed (claudeAgent) for turn/setPermissionMode: ${BYPASS_DISABLED}` &&
    // Effect includes the SDK cause and stack frames. A second failure keeps delivery uncertain.
    trace.every(
      (line) =>
        /^\s+at /u.test(line) || line === `  [cause]: Error: ${BYPASS_DISABLED}` || line === "}",
    )
  );
}
