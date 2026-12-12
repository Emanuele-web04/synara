// Shared lifecycle and metadata for a single terminal panel.

import { t } from "~/i18n";
import { type ThreadId } from "@synara/contracts";
import { type TerminalCliKind } from "@synara/shared/terminalThreads";
import { useState } from "react";

import {
  confirmTerminalTabClose,
  resolveTerminalCloseTitle,
  shouldPromptForTerminalClose,
} from "~/lib/terminalCloseConfirmation";
import { dockTerminalThreadId } from "~/lib/dockTerminalScope";
import { requestComposerFocus } from "~/composerFocusRequestStore";
import { readNativeApi } from "~/nativeApi";
import { selectRightDockState, useRightDockStore } from "~/rightDockStore";
import { selectBottomTerminalState, useBottomTerminalStore } from "~/bottomTerminalStore";
import {
  findTerminalTileLeafById,
  resolveActiveBottomTerminalTab,
} from "~/bottomTerminalStore.logic";
import { selectThreadTerminalState, useTerminalStateStore } from "~/terminalStateStore";
import { disposeAndCloseTerminalSession } from "~/components/terminal/terminalSession";
import { toastManager } from "~/components/ui/toast";

type TerminalMetadata = { cliKind: TerminalCliKind | null; label: string };
type TerminalActivity = {
  hasRunningSubprocess: boolean;
  agentState: "running" | "attention" | "review" | null;
};

export function useTerminalSurfaceController(threadId: ThreadId) {
  const terminalState = useTerminalStateStore((state) =>
    selectThreadTerminalState(state.terminalStateByThreadId, threadId),
  );
  const openTerminalThreadPage = useTerminalStateStore((s) => s.openTerminalThreadPage);
  const closeExitedTerminalStore = useTerminalStateStore((s) => s.closeExitedTerminal);
  const setTerminalMetadataStore = useTerminalStateStore((s) => s.setTerminalMetadata);
  const setTerminalActivityStore = useTerminalStateStore((s) => s.setTerminalActivity);

  const [focusRequestId, setFocusRequestId] = useState(0);
  const bumpFocusRequest = () => setFocusRequestId((value) => value + 1);

  const disposeExitedTerminal = (terminalId: string) => {
    disposeAndCloseTerminalSession({
      api: readNativeApi(),
      threadId,
      terminalId,
      processAlreadyExited: true,
    });
  };

  const handleTerminalSessionExited = (terminalId: string) => {
    disposeExitedTerminal(terminalId);
    closeExitedTerminalStore(threadId, terminalId);
    bumpFocusRequest();
  };

  const handleDockTerminalSessionExited = (terminalId: string) => {
    disposeExitedTerminal(terminalId);
    const disposition = closeExitedTerminalStore(threadId, terminalId);
    bumpFocusRequest();
    return disposition;
  };

  const setTerminalMetadata = (terminalId: string, metadata: TerminalMetadata) =>
    setTerminalMetadataStore(threadId, terminalId, metadata);

  const setTerminalActivity = (terminalId: string, activity: TerminalActivity) =>
    setTerminalActivityStore(threadId, terminalId, activity);

  return {
    terminalState,
    focusRequestId,
    bumpFocusRequest,
    openTerminalThreadPage,
    handleTerminalSessionExited,
    handleDockTerminalSessionExited,
    setTerminalMetadata,
    setTerminalActivity,
  };
}

export async function closeTerminalSurface(
  threadId: ThreadId,
  confirmationEnabled: boolean,
  paneId?: string,
) {
  const store = useTerminalStateStore.getState();
  const terminalState = selectThreadTerminalState(store.terminalStateByThreadId, threadId);
  const terminalId =
    paneId && terminalState.dockTerminalIdsByPaneId
      ? terminalState.dockTerminalIdsByPaneId[paneId]
      : terminalState.activeTerminalId;
  if (!terminalId) return true;
  const api = readNativeApi();
  const confirmed = await confirmTerminalTabClose({
    api,
    enabled: shouldPromptForTerminalClose({
      confirmationEnabled,
      runningTerminalIds: terminalState.runningTerminalIds,
      terminalAttentionStatesById: terminalState.terminalAttentionStatesById,
      terminalId,
    }),
    terminalTitle: resolveTerminalCloseTitle({
      terminalId,
      terminalLabelsById: terminalState.terminalLabelsById,
      terminalTitleOverridesById: terminalState.terminalTitleOverridesById,
    }),
  });
  if (!confirmed) {
    return false;
  }
  await disposeAndCloseTerminalSession({ api, threadId, terminalId, requireStructuredClose: true });
  store.closeTerminal(threadId, terminalId);
  return true;
}

// Dock-terminal panes in the regular chat layout run their session under a synthetic
// scope (dockTerminalThreadId) while the pane itself lives in the right dock, so the
// host thread's terminalOpen/activeTerminalId cannot reach them. Focus tells the two
// surfaces apart: the focused element sits inside the pane's data-dock-pane-id marker.
export function focusedDockTerminalPaneId(hostThreadId: ThreadId): string | null {
  const activeElement = document.activeElement;
  const paneId =
    activeElement instanceof Element
      ? (activeElement.closest("[data-dock-pane-id]")?.getAttribute("data-dock-pane-id") ?? null)
      : null;
  if (paneId === null) return null;
  const pane = selectRightDockState(hostThreadId)(useRightDockStore.getState()).panes.find(
    (candidate) => candidate.id === paneId,
  );
  return pane?.kind === "terminal" ? paneId : null;
}

// Shows or hides a terminal beside the chat (the rightDock.terminal command). Hiding the
// dock gives focus back to the host's composer, which the hidden terminal would keep.
export function toggleDockTerminalPane(hostThreadId: ThreadId): void {
  useRightDockStore.getState().toggleTerminalPane(hostThreadId);
  if (!selectRightDockState(hostThreadId)(useRightDockStore.getState()).open) {
    requestComposerFocus(hostThreadId);
  }
}

export async function closeDockTerminalPane(input: {
  hostThreadId: ThreadId;
  paneId: string;
  confirmationEnabled: boolean;
}): Promise<void> {
  try {
    const closed = await closeTerminalSurface(
      dockTerminalThreadId(input.hostThreadId),
      input.confirmationEnabled,
      input.paneId,
    );
    if (closed) {
      useRightDockStore.getState().closePane(input.hostThreadId, input.paneId);
    }
  } catch (error: unknown) {
    toastManager.add({
      type: "error",
      title: t("chat:unableToCloseTerminal"),
      description: error instanceof Error ? error.message : t("common:pleaseTryAgain"),
    });
  }
}

export function focusedBottomTerminalPane(
  hostThreadId: ThreadId,
): { tabId: string; paneId: string; terminalId: string } | null {
  const activeElement = document.activeElement;
  const tileElement =
    activeElement instanceof Element
      ? activeElement.closest<HTMLElement>("[data-bottom-terminal-pane-id]")
      : null;
  const paneId = tileElement?.getAttribute("data-bottom-terminal-pane-id") ?? null;
  const tabId = tileElement?.getAttribute("data-bottom-terminal-tab-id") ?? null;
  const hostAttr = tileElement?.getAttribute("data-bottom-terminal-host-id") ?? null;
  if (!paneId || !tabId || (hostAttr && hostAttr !== hostThreadId)) {
    return null;
  }
  const bottomState = selectBottomTerminalState(hostThreadId)(useBottomTerminalStore.getState());
  const tab = bottomState.tabs.find((candidate) => candidate.id === tabId);
  if (!tab) return null;
  const leaf = findTerminalTileLeafById(tab.root, paneId);
  return leaf ? { tabId: tab.id, paneId: leaf.id, terminalId: leaf.terminalId } : null;
}

export async function closeBottomTerminalPane(input: {
  hostThreadId: ThreadId;
  tabId?: string;
  paneId?: string;
  confirmationEnabled: boolean;
}): Promise<boolean> {
  try {
    const bottomStore = useBottomTerminalStore.getState();
    const bottomState = selectBottomTerminalState(input.hostThreadId)(bottomStore);
    const tab = input.tabId
      ? bottomState.tabs.find((candidate) => candidate.id === input.tabId)
      : resolveActiveBottomTerminalTab(bottomState);
    if (!tab) return false;

    const targetPaneId = input.paneId ?? tab.focusedPaneId;
    const leaf = findTerminalTileLeafById(tab.root, targetPaneId);
    if (!leaf) return false;

    const scopeId = dockTerminalThreadId(input.hostThreadId);
    const terminalStore = useTerminalStateStore.getState();
    const terminalState = selectThreadTerminalState(terminalStore.terminalStateByThreadId, scopeId);
    const api = readNativeApi();
    const confirmed = await confirmTerminalTabClose({
      api,
      enabled: shouldPromptForTerminalClose({
        confirmationEnabled: input.confirmationEnabled,
        runningTerminalIds: terminalState.runningTerminalIds,
        terminalAttentionStatesById: terminalState.terminalAttentionStatesById,
        terminalId: leaf.terminalId,
      }),
      terminalTitle: resolveTerminalCloseTitle({
        terminalId: leaf.terminalId,
        terminalLabelsById: terminalState.terminalLabelsById,
        terminalTitleOverridesById: terminalState.terminalTitleOverridesById,
      }),
    });
    if (!confirmed) return false;

    await disposeAndCloseTerminalSession({
      api,
      threadId: scopeId,
      terminalId: leaf.terminalId,
      requireStructuredClose: true,
    });
    terminalStore.closeTerminal(scopeId, leaf.terminalId);
    bottomStore.closePane(input.hostThreadId, tab.id, leaf.id);
    useRightDockStore.getState().closePane(input.hostThreadId, leaf.id);
    return true;
  } catch (error: unknown) {
    toastManager.add({
      type: "error",
      title: t("chat:unableToCloseTerminal"),
      description: error instanceof Error ? error.message : t("common:pleaseTryAgain"),
    });
    return false;
  }
}
