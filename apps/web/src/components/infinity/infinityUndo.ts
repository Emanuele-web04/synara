import { t } from "~/i18n";
import { useInfinityStore } from "~/infinityStore";
import { showUndoToast } from "~/lib/threadUndoToast";

function showLayoutUndo(stepId: number, message: string): void {
  showUndoToast(`infinity-undo:${stepId}`, {
    message,
    // Already undone (⌘Z got there first) or gone from the history: nothing left to do.
    onUndo: () => {
      useInfinityStore.getState().undoEntry(stepId);
      return true;
    },
  });
}

/** Takes a pane off its desktop (the chat itself stays), with an Undo toast. */
export function closeInfinityPane(desktopId: string, paneId: string): void {
  const stepId = useInfinityStore.getState().removePane(desktopId, paneId);
  if (stepId !== null) showLayoutUndo(stepId, t("workspace:infinityPaneClosed"));
}

/** Deletes a desktop's layout (every chat on it stays where it is), with an Undo toast. */
export function deleteInfinityDesktopWithUndo(desktopId: string): void {
  const stepId = useInfinityStore.getState().deleteDesktop(desktopId);
  if (stepId !== null) showLayoutUndo(stepId, t("workspace:infinityDesktopDeleted"));
}
