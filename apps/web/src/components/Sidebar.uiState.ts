import { executionStorage } from "../lib/hosts/executionStorage";

import { normalizeWorkspaceRootForComparison } from "@synara/shared/threadWorkspace";
import type { LastThreadRoute } from "../chatRouteRestore";
import type { ActivityGroupMode, ActivityScopeSelection } from "./SidebarActivityView.logic";

const SIDEBAR_UI_STATE_STORAGE_KEY = "synara:sidebar-ui:v1";

const sameTabWriteListeners = new Set<() => void>();
// The sidebar adopts writes made outside it in this tab as it adopts another tab's.
const outsideWriteListeners = new Set<(state: SidebarUiState) => void>();

export type SidebarUiState = {
  chatSectionExpanded: boolean;
  chatThreadListExtraPages: number;
  projectThreadListExtraPagesByCwd: Record<string, number>;
  dismissedThreadStatusKeyByThreadId: Record<string, string>;
  lastThreadRoute: LastThreadRoute | null;
  activityViewEnabled: boolean;
  activityScope: ActivityScopeSelection;
  activityGroupMode: ActivityGroupMode;
};

const DEFAULT_SIDEBAR_UI_STATE: SidebarUiState = {
  chatSectionExpanded: false,
  chatThreadListExtraPages: 0,
  projectThreadListExtraPagesByCwd: {},
  dismissedThreadStatusKeyByThreadId: {},
  lastThreadRoute: null,
  activityViewEnabled: false,
  activityScope: null,
  activityGroupMode: "time",
};

// Persisted paging is a request, clamped at render time; this cap only guards against corrupted stored values.
const MAX_PERSISTED_THREAD_LIST_EXTRA_PAGES = 1000;

export function normalizeSidebarProjectThreadListCwd(cwd: string): string {
  return normalizeWorkspaceRootForComparison(cwd);
}

function sanitizeThreadListExtraPages(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return 0;
  }
  return Math.min(Math.max(0, Math.floor(value)), MAX_PERSISTED_THREAD_LIST_EXTRA_PAGES);
}

function sanitizeActivityScope(value: unknown): ActivityScopeSelection {
  return typeof value === "string" && value.length > 0 ? (value as ActivityScopeSelection) : null;
}

function sanitizeProjectThreadListExtraPagesByCwd(
  value: Record<string, unknown> | undefined,
): Record<string, number> {
  const extraPagesByCwd: Record<string, number> = {};
  for (const [cwd, rawExtraPages] of Object.entries(value ?? {})) {
    if (typeof cwd !== "string") {
      continue;
    }
    const normalizedCwd = normalizeSidebarProjectThreadListCwd(cwd);
    const extraPages = sanitizeThreadListExtraPages(rawExtraPages);
    if (normalizedCwd.length === 0 || extraPages <= 0) {
      continue;
    }
    extraPagesByCwd[normalizedCwd] = Math.max(extraPagesByCwd[normalizedCwd] ?? 0, extraPages);
  }
  return extraPagesByCwd;
}

export function readSidebarUiState(): SidebarUiState {
  if (typeof window === "undefined") {
    return DEFAULT_SIDEBAR_UI_STATE;
  }

  try {
    const raw = executionStorage.getItem(SIDEBAR_UI_STATE_STORAGE_KEY);
    if (!raw) {
      return DEFAULT_SIDEBAR_UI_STATE;
    }

    const parsed = JSON.parse(raw) as {
      chatSectionExpanded?: boolean;
      chatThreadListExtraPages?: number;
      projectThreadListExtraPagesByCwd?: Record<string, unknown>;
      chatThreadListExpanded?: boolean;
      expandedProjectThreadListCwds?: string[];
      dismissedThreadStatusKeyByThreadId?: Record<string, string>;
      lastThreadRoute?: {
        threadId?: unknown;
        splitViewId?: unknown;
      } | null;
      activityViewEnabled?: boolean;
      activityScope?: unknown;
      activityGroupMode?: unknown;
    };

    const lastThreadRoute =
      parsed.lastThreadRoute &&
      typeof parsed.lastThreadRoute.threadId === "string" &&
      parsed.lastThreadRoute.threadId.length > 0
        ? {
            threadId: parsed.lastThreadRoute.threadId,
            ...(typeof parsed.lastThreadRoute.splitViewId === "string" &&
            parsed.lastThreadRoute.splitViewId.length > 0
              ? { splitViewId: parsed.lastThreadRoute.splitViewId }
              : {}),
          }
        : null;

    const projectThreadListExtraPagesByCwd = sanitizeProjectThreadListExtraPagesByCwd(
      parsed.projectThreadListExtraPagesByCwd,
    );
    for (const legacyCwd of parsed.expandedProjectThreadListCwds ?? []) {
      if (typeof legacyCwd !== "string") {
        continue;
      }
      const normalizedCwd = normalizeSidebarProjectThreadListCwd(legacyCwd);
      if (normalizedCwd.length === 0 || projectThreadListExtraPagesByCwd[normalizedCwd]) {
        continue;
      }
      projectThreadListExtraPagesByCwd[normalizedCwd] = 1;
    }

    return {
      chatSectionExpanded: parsed.chatSectionExpanded === true,
      chatThreadListExtraPages:
        parsed.chatThreadListExtraPages === undefined && parsed.chatThreadListExpanded === true
          ? 1
          : sanitizeThreadListExtraPages(parsed.chatThreadListExtraPages),
      projectThreadListExtraPagesByCwd,
      dismissedThreadStatusKeyByThreadId: Object.fromEntries(
        Object.entries(parsed.dismissedThreadStatusKeyByThreadId ?? {}).filter(
          ([threadId, statusKey]) =>
            typeof threadId === "string" &&
            threadId.length > 0 &&
            typeof statusKey === "string" &&
            statusKey.length > 0,
        ),
      ),
      lastThreadRoute,
      activityViewEnabled: parsed.activityViewEnabled === true,
      activityScope: sanitizeActivityScope(parsed.activityScope),
      activityGroupMode: parsed.activityGroupMode === "project" ? "project" : "time",
    };
  } catch {
    return DEFAULT_SIDEBAR_UI_STATE;
  }
}

/** Every tab persists this key wholesale, so without adopting external writes two tabs fight over fields like the Activity toggle. */
export function subscribeSidebarUiState(listener: (state: SidebarUiState) => void): () => void {
  if (typeof window === "undefined") {
    return () => {};
  }
  const handleStorage = (event: StorageEvent) => {
    if (event.key !== SIDEBAR_UI_STATE_STORAGE_KEY) return;
    listener(readSidebarUiState());
  };
  outsideWriteListeners.add(listener);
  window.addEventListener("storage", handleStorage);
  return () => {
    outsideWriteListeners.delete(listener);
    window.removeEventListener("storage", handleStorage);
  };
}

/**
 * Dismisses a thread's status pill (or, with null, brings it back) from outside the sidebar,
 * as the sidebar's own dismiss does, so the Inbox and the sidebar keep one set.
 */
export function setThreadStatusDismissalOutsideSidebar(
  threadId: string,
  statusKey: string | null,
): void {
  const state = readSidebarUiState();
  const { [threadId]: current, ...others } = state.dismissedThreadStatusKeyByThreadId;
  if ((current ?? null) === statusKey) return;
  const next: SidebarUiState = {
    ...state,
    dismissedThreadStatusKeyByThreadId: statusKey ? { ...others, [threadId]: statusKey } : others,
  };
  persistSidebarUiState(next);
  for (const listener of outsideWriteListeners) listener(next);
}

let snapshotRaw: string | null | undefined;
let snapshot: SidebarUiState = DEFAULT_SIDEBAR_UI_STATE;

/** Parsed again only when the stored text changed, so it keeps one reference between writes as useSyncExternalStore requires. */
export function readSidebarUiStateSnapshot(): SidebarUiState {
  if (typeof window === "undefined") {
    return DEFAULT_SIDEBAR_UI_STATE;
  }
  let raw: string | null = null;
  try {
    raw = window.localStorage.getItem(SIDEBAR_UI_STATE_STORAGE_KEY);
  } catch {
    raw = null;
  }
  if (raw !== snapshotRaw) {
    snapshotRaw = raw;
    snapshot = readSidebarUiState();
  }
  return snapshot;
}

export function subscribeSidebarUiStateWrites(listener: () => void): () => void {
  if (typeof window === "undefined") {
    return () => {};
  }
  const handleStorage = (event: StorageEvent) => {
    if (event.key === SIDEBAR_UI_STATE_STORAGE_KEY) listener();
  };
  sameTabWriteListeners.add(listener);
  window.addEventListener("storage", handleStorage);
  return () => {
    sameTabWriteListeners.delete(listener);
    window.removeEventListener("storage", handleStorage);
  };
}

export function persistSidebarUiState(input: SidebarUiState): void {
  if (typeof window === "undefined") {
    return;
  }

  try {
    executionStorage.setItem(
      SIDEBAR_UI_STATE_STORAGE_KEY,
      JSON.stringify({
        chatSectionExpanded: input.chatSectionExpanded,
        chatThreadListExtraPages: sanitizeThreadListExtraPages(input.chatThreadListExtraPages),
        projectThreadListExtraPagesByCwd: sanitizeProjectThreadListExtraPagesByCwd(
          input.projectThreadListExtraPagesByCwd,
        ),
        dismissedThreadStatusKeyByThreadId: Object.fromEntries(
          Object.entries(input.dismissedThreadStatusKeyByThreadId).filter(
            ([threadId, statusKey]) => threadId.length > 0 && statusKey.length > 0,
          ),
        ),
        lastThreadRoute: input.lastThreadRoute
          ? {
              threadId: input.lastThreadRoute.threadId,
              ...(input.lastThreadRoute.splitViewId
                ? { splitViewId: input.lastThreadRoute.splitViewId }
                : {}),
            }
          : null,
        activityViewEnabled: input.activityViewEnabled,
        activityScope: sanitizeActivityScope(input.activityScope),
        activityGroupMode: input.activityGroupMode === "project" ? "project" : "time",
      }),
    );
  } catch {
    return;
  }
  for (const listener of sameTabWriteListeners) listener();
}
