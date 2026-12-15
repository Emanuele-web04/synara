import type { ThreadId } from "@synara/contracts";
import { dockTerminalScopeId } from "@synara/shared/terminalThreads";

// Right-dock terminals run as an independent session set from the bottom drawer.
// They reuse the per-thread terminal store/runtime keyed by this synthetic scope so
// xterm instances never collide with the host thread's drawer terminals.
export { DOCK_TERMINAL_SCOPE_PREFIX } from "@synara/shared/terminalThreads";

export function dockTerminalThreadId(hostThreadId: ThreadId): ThreadId {
  return dockTerminalScopeId(hostThreadId) as ThreadId;
}
