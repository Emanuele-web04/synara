// FILE: rendererIdleMemoryReclamationBridge.ts
// Purpose: Feeds route-switch, thread-eviction, and active-turn signals into the desktop
//          preload idle memory reclamation controller without polling when idle.
// Layer: Web runtime memory coordination
// Exports: hasActiveRendererThreadWork and attachRendererIdleMemoryReclamationBridge.

import type { DesktopBridge } from "@synara/contracts";

import { isSessionOrLatestTurnStartingOrRunning } from "../session-logic";
import { useStore, type AppState } from "../store";
import { subscribeThreadDetailEvictions } from "../threadDetailSubscriptionRetention";

export function hasActiveRendererThreadWork(state: AppState): boolean {
  for (const summary of Object.values(state.sidebarThreadSummaryById)) {
    if (
      summary.hasLiveTailWork ||
      isSessionOrLatestTurnStartingOrRunning(
        summary.session?.orchestrationStatus,
        summary.latestTurn?.state,
      )
    ) {
      return true;
    }
  }
  const sessionsById = state.threadSessionById;
  if (sessionsById) {
    for (const session of Object.values(sessionsById)) {
      if (
        session !== null &&
        (session.orchestrationStatus === "starting" ||
          session.orchestrationStatus === "running" ||
          session.activeTurnId !== null)
      ) {
        return true;
      }
    }
  }
  const turnStatesById = state.threadTurnStateById;
  if (turnStatesById) {
    for (const turnState of Object.values(turnStatesById)) {
      if (turnState.latestTurn?.state === "running") {
        return true;
      }
    }
  }
  return false;
}

interface RouterSubscribeTarget {
  readonly subscribe: (eventType: "onResolved", listener: () => void) => () => void;
}

let activeBridgeCleanup: (() => void) | null = null;

export function attachRendererIdleMemoryReclamationBridge(
  router: RouterSubscribeTarget,
  bridge: DesktopBridge["memoryReclamation"] | undefined = typeof window !== "undefined"
    ? window.desktopBridge?.memoryReclamation
    : undefined,
): () => void {
  activeBridgeCleanup?.();
  activeBridgeCleanup = null;

  if (!bridge) {
    return () => undefined;
  }

  let lastSidebarSummaries = useStore.getState().sidebarThreadSummaryById;
  let lastSessionsById = useStore.getState().threadSessionById;
  let lastTurnStatesById = useStore.getState().threadTurnStateById;
  let lastBusy = hasActiveRendererThreadWork(useStore.getState());
  bridge.setBusy(lastBusy);

  const unsubscribeStore = useStore.subscribe((state) => {
    if (
      state.sidebarThreadSummaryById === lastSidebarSummaries &&
      state.threadSessionById === lastSessionsById &&
      state.threadTurnStateById === lastTurnStatesById
    ) {
      return;
    }
    lastSidebarSummaries = state.sidebarThreadSummaryById;
    lastSessionsById = state.threadSessionById;
    lastTurnStatesById = state.threadTurnStateById;

    const nextBusy = hasActiveRendererThreadWork(state);
    if (nextBusy !== lastBusy) {
      lastBusy = nextBusy;
      bridge.setBusy(nextBusy);
    }
  });

  const unsubscribeEvictions = subscribeThreadDetailEvictions(() => {
    bridge.notifyCandidate();
  });

  const unsubscribeRouter = router.subscribe("onResolved", () => {
    bridge.notifyCandidate();
  });

  const cleanup = () => {
    unsubscribeStore();
    unsubscribeEvictions();
    unsubscribeRouter();
    if (activeBridgeCleanup === cleanup) {
      activeBridgeCleanup = null;
    }
  };
  activeBridgeCleanup = cleanup;
  return cleanup;
}
