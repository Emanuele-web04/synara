import type { ThreadId } from "@synara/contracts";
import { dockTerminalScopeId } from "@synara/shared/terminalThreads";

// Right-dock terminals are a separate session set; the synthetic scope keeps xterm instances from colliding with drawer terminals.
export { DOCK_TERMINAL_SCOPE_PREFIX } from "@synara/shared/terminalThreads";

export function dockTerminalThreadId(hostThreadId: ThreadId): ThreadId {
  return dockTerminalScopeId(hostThreadId) as ThreadId;
}
