import { readWorkspaceFrame } from "./lib/hosts/workspaceFrame";
import { executionNamespace } from "./lib/hosts/executionContext";
import { executionSessionStorage } from "./lib/hosts/executionStorage";

import {
  createBrowserHistory,
  createHashHistory,
  createMemoryHistory,
} from "@tanstack/react-router";
import { useEffect, useState } from "react";

import { isElectron } from "./env";

type RouterHistory = ReturnType<typeof createBrowserHistory>;
type HistorySubscriberEvent = Parameters<Parameters<RouterHistory["subscribe"]>[0]>[0];
type HistorySubscriberAction = HistorySubscriberEvent["action"];

const HISTORY_STATE_INDEX_KEY = "__TSR_index";

function createAppHistory(): RouterHistory {
  if (typeof window === "undefined") {
    return createMemoryHistory({ initialEntries: ["/"] });
  }
  // Electron loads the app from a file-backed shell, so hash history avoids path resolution issues.
  const history = readWorkspaceFrame()
    ? createMemoryHistory({ initialEntries: ["/"] })
    : isElectron
      ? createHashHistory()
      : createBrowserHistory();
  const scope = executionNamespace();
  if (!scope) return history;
  const push = history.push.bind(history);
  const replace = history.replace.bind(history);
  history.push = (href, state, options) =>
    push(href, { ...state, synaraExecution: scope }, options);
  history.replace = (href, state, options) =>
    replace(href, { ...state, synaraExecution: scope }, options);
  const previousScope = history.location.state.synaraExecution;
  const remembered = executionSessionStorage.getItem("last-route:v1");
  const explicitCanvasEntry = !previousScope && /^\/canvas(?:\/|$)/.test(history.location.pathname);
  if (
    !explicitCanvasEntry &&
    previousScope !== scope &&
    remembered?.startsWith("/") &&
    !remembered.startsWith("//")
  )
    history.replace(remembered);
  else history.replace(previousScope && previousScope !== scope ? "/" : history.location.href);
  history.flush();
  history.subscribe(() => {
    if (history.location.state.synaraExecution !== scope) {
      history.replace("/");
      return;
    }
    executionSessionStorage.setItem("last-route:v1", history.location.href);
  });
  return history;
}

export const appHistory: RouterHistory = createAppHistory();

const appHistoryMaxIndexByHistory = new WeakMap<RouterHistory, number>();

function readCurrentHistoryIndex(history: RouterHistory): number | null {
  const index = history.location.state[HISTORY_STATE_INDEX_KEY];
  return typeof index === "number" && Number.isFinite(index) ? index : null;
}

function resolveKnownAppHistoryMaxIndex(history: RouterHistory, currentIndex: number): number {
  const knownMaxIndex = appHistoryMaxIndexByHistory.get(history);
  if (typeof knownMaxIndex === "number") {
    return knownMaxIndex;
  }

  appHistoryMaxIndexByHistory.set(history, currentIndex);
  return currentIndex;
}

// Browser-global history.length cannot tell if Forward is available, so track the highest app-owned history index.
export function syncAppNavigationState(
  history: RouterHistory = appHistory,
  action?: HistorySubscriberAction,
): AppNavigationState {
  const currentIndex = readCurrentHistoryIndex(history);
  if (currentIndex === null) {
    return {
      canGoBack: history.canGoBack(),
      canGoForward: false,
    };
  }

  const knownMaxIndex = resolveKnownAppHistoryMaxIndex(history, currentIndex);
  const nextMaxIndex =
    action?.type === "PUSH" ? currentIndex : Math.max(knownMaxIndex, currentIndex);
  if (nextMaxIndex !== knownMaxIndex) {
    appHistoryMaxIndexByHistory.set(history, nextMaxIndex);
  }

  return {
    canGoBack: history.canGoBack(),
    canGoForward: currentIndex < nextMaxIndex,
  };
}

export interface AppNavigationState {
  canGoBack: boolean;
  canGoForward: boolean;
}

export function goBackInAppHistory(history: RouterHistory = appHistory): void {
  history.flush();
  history.back();
}

export function goForwardInAppHistory(history: RouterHistory = appHistory): void {
  history.flush();
  history.forward();
}

export function resolveAppNavigationState(history: RouterHistory = appHistory): AppNavigationState {
  const currentIndex = readCurrentHistoryIndex(history);
  if (currentIndex === null) {
    return {
      canGoBack: history.canGoBack(),
      canGoForward: false,
    };
  }

  const knownMaxIndex = resolveKnownAppHistoryMaxIndex(history, currentIndex);
  return {
    canGoBack: history.canGoBack(),
    canGoForward: currentIndex < knownMaxIndex,
  };
}

export function useAppNavigationState(): AppNavigationState {
  const [navigationState, setNavigationState] = useState(() => resolveAppNavigationState());

  useEffect(() => {
    const updateNavigationState = (event?: HistorySubscriberEvent) =>
      setNavigationState(syncAppNavigationState(appHistory, event?.action));
    const unsubscribe = appHistory.subscribe(updateNavigationState);
    updateNavigationState();
    return unsubscribe;
  }, []);

  return navigationState;
}

declare module "@tanstack/react-router" {
  interface HistoryState {
    synaraExecution?: string;
  }
}
