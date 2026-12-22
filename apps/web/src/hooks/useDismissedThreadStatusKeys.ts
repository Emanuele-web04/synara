import { useSyncExternalStore } from "react";

import {
  readSidebarUiStateSnapshot,
  subscribeSidebarUiStateWrites,
} from "../components/Sidebar.uiState";

const NO_DISMISSALS: Readonly<Record<string, string>> = {};

export function useDismissedThreadStatusKeys(): Readonly<Record<string, string>> {
  return useSyncExternalStore(
    subscribeSidebarUiStateWrites,
    () => readSidebarUiStateSnapshot().dismissedThreadStatusKeyByThreadId,
    () => NO_DISMISSALS,
  );
}
