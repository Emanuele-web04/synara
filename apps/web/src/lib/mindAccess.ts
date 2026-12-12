import type { AuthSessionState } from "@synara/contracts";
import { readExecutionContext } from "./hosts/executionContext";

/**
 * Local auth-disabled servers grant the workspace owner role at the WebSocket
 * boundary without creating an HTTP browser session. Paired clients still
 * need an explicit owner role.
 */
export function canAccessMind(session: AuthSessionState | undefined): boolean {
  // HTTP auth belongs to the controller. The remote RPC bridge always uses a client session.
  if (readExecutionContext()?.remote) return false;
  if (session?.role === "owner") return true;
  return session?.authenticated === false && session.auth.authEnabled === false;
}
