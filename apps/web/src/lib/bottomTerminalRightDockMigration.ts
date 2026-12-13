// FILE: bottomTerminalRightDockMigration.ts
// Purpose: Moves compact bottom-terminal tiles back into right-dock terminal panes when the compact layout is disabled.
// Layer: Terminal UI state helpers
// Depends on: bottomTerminalStore, rightDockStore, and terminalStateStore sharing the synthetic dock-terminal scope.

import type { ThreadId } from "@synara/contracts";

import { selectBottomTerminalState, useBottomTerminalStore } from "~/bottomTerminalStore";
import {
  collectTerminalTileLeaves,
  findTerminalTileLeafById,
  resolveActiveBottomTerminalTab,
} from "~/bottomTerminalStore.logic";
import { dockTerminalThreadId } from "~/lib/dockTerminalScope";
import { selectRightDockState, useRightDockStore } from "~/rightDockStore";
import { createRightDockPane } from "~/rightDockStore.logic";
import { selectThreadTerminalState, useTerminalStateStore } from "~/terminalStateStore";

/**
 * Gives every bottom-terminal tile a right-dock owner with the same pane and
 * terminal ids, then clears the bottom-only layout. Reusing both ids lets the
 * existing dock terminal runtime attach to the live session instead of
 * spawning a replacement, while clearing the tiles prevents two visible owners
 * from drifting when the compact layout is enabled again later. Returns the
 * number of newly created right-dock panes.
 */
export function migrateBottomTerminalPanesToRightDock(hostThreadId: ThreadId): number {
  const bottomState = selectBottomTerminalState(hostThreadId)(useBottomTerminalStore.getState());
  const leaves = bottomState.tabs.flatMap((tab) => collectTerminalTileLeaves(tab.root));
  if (leaves.length === 0) return 0;

  const activeTab = resolveActiveBottomTerminalTab(bottomState);
  const activeLeaf = activeTab
    ? (findTerminalTileLeafById(activeTab.root, activeTab.focusedPaneId) ??
      collectTerminalTileLeaves(activeTab.root)[0])
    : undefined;
  const uniqueLeaves = [...new Map(leaves.map((leaf) => [leaf.id, leaf])).values()];

  // DockTerminalPane resolves its session through this pane-id mapping. Seed it
  // before the pane exists so mounting attaches to the tile's live terminalId.
  const scopeId = dockTerminalThreadId(hostThreadId);
  const terminalStore = useTerminalStateStore.getState();
  for (const leaf of uniqueLeaves) {
    terminalStore.ensureDockTerminal(scopeId, leaf.id, leaf.terminalId);
  }
  const migrationActiveLeaf = activeLeaf ?? uniqueLeaves[0];
  if (migrationActiveLeaf) {
    terminalStore.setActiveTerminal(scopeId, migrationActiveLeaf.terminalId);
  }

  let migratedCount = 0;
  useRightDockStore.setState((store) => {
    const current = selectRightDockState(hostThreadId)(store);
    const existingTerminalPaneIds = new Set(
      current.panes.filter((pane) => pane.kind === "terminal").map((pane) => pane.id),
    );
    const missingLeaves = uniqueLeaves.filter((leaf) => !existingTerminalPaneIds.has(leaf.id));
    const additions = missingLeaves.map((leaf) =>
      createRightDockPane({ paneId: leaf.id, kind: "terminal" }),
    );
    const panes = [...current.panes, ...additions];
    const open = current.open || bottomState.open;
    const activePaneId =
      bottomState.open && activeLeaf
        ? activeLeaf.id
        : current.open
          ? (current.activePaneId ?? additions[0]?.id ?? null)
          : (migrationActiveLeaf?.id ?? current.activePaneId ?? additions[0]?.id ?? null);
    migratedCount = missingLeaves.length;
    if (
      missingLeaves.length === 0 &&
      open === current.open &&
      activePaneId === current.activePaneId
    ) {
      return {};
    }

    return {
      dockStateByThreadId: {
        ...store.dockStateByThreadId,
        [hostThreadId]: { open, panes, activePaneId },
      },
    };
  });

  useBottomTerminalStore.setState((store) => {
    const current = selectBottomTerminalState(hostThreadId)(store);
    if (current.tabs.length === 0) return {};
    return {
      byThreadId: {
        ...store.byThreadId,
        [hostThreadId]: {
          ...current,
          open: false,
          maximized: false,
          tabs: [],
          activeTabId: null,
        },
      },
    };
  });

  return migratedCount;
}

/** Migrates every persisted compact bottom-terminal thread, returning the number of newly created dock panes. */
export function migrateAllBottomTerminalPanesToRightDock(): number {
  let migratedCount = 0;
  for (const threadId of Object.keys(useBottomTerminalStore.getState().byThreadId)) {
    migratedCount += migrateBottomTerminalPanesToRightDock(threadId as ThreadId);
  }
  return migratedCount;
}

/**
 * Removes the dock owner created for a bottom tile once its terminal session is
 * gone. Session-exit callbacks can arrive after the bottom-only layout was
 * cleared, when the tile lookup itself no longer knows the pane id.
 */
export function removeMigratedRightDockTerminalPane(
  hostThreadId: ThreadId,
  terminalId: string,
): boolean {
  const scopeId = dockTerminalThreadId(hostThreadId);
  const terminalState = selectThreadTerminalState(
    useTerminalStateStore.getState().terminalStateByThreadId,
    scopeId,
  );
  const paneId = Object.entries(terminalState.dockTerminalIdsByPaneId ?? {}).find(
    ([, candidateTerminalId]) => candidateTerminalId === terminalId,
  )?.[0];
  if (!paneId) return false;
  const rightDockStore = useRightDockStore.getState();
  const pane = selectRightDockState(hostThreadId)(rightDockStore).panes.find(
    (candidate) => candidate.id === paneId && candidate.kind === "terminal",
  );
  if (!pane) return false;
  rightDockStore.removePane(hostThreadId, paneId);
  return true;
}
