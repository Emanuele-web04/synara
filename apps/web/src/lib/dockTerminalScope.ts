// FILE: dockTerminalScope.ts
// Purpose: Derive the stable terminal scope id shared by right-dock panes and compact bottom-terminal tiles.
// Layer: Terminal scope helpers
// Exports: dock terminal scope prefix + id factory shared by the dock pane and cleanup.

import type { ThreadId } from "@synara/contracts";
import { dockTerminalScopeId } from "@synara/shared/terminalThreads";

// Both terminal surfaces reuse the per-thread terminal store/runtime keyed by this
// synthetic scope so ownership can move between them without replacing the session.
export { DOCK_TERMINAL_SCOPE_PREFIX } from "@synara/shared/terminalThreads";

export function dockTerminalThreadId(hostThreadId: ThreadId): ThreadId {
  return dockTerminalScopeId(hostThreadId) as ThreadId;
}
