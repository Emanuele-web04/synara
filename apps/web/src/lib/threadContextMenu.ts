import type { ContextMenuItem, ThreadId } from "@synara/contracts";

export interface ThreadContextMenuOptions {
  extraItems?: readonly ContextMenuItem[] | undefined;
  onExtraAction?: ((itemId: string) => Promise<void> | void) | undefined;
}

type ThreadContextMenuHandler = (
  threadId: ThreadId,
  position: { x: number; y: number },
  options?: ThreadContextMenuOptions,
) => Promise<void>;

let activeThreadContextMenuHandler: ThreadContextMenuHandler | null = null;

export function registerThreadContextMenu(handler: ThreadContextMenuHandler): () => void {
  activeThreadContextMenuHandler = handler;
  return () => {
    if (activeThreadContextMenuHandler === handler) {
      activeThreadContextMenuHandler = null;
    }
  };
}

export function showThreadContextMenu(
  threadId: ThreadId,
  position: { x: number; y: number },
  options?: ThreadContextMenuOptions,
): boolean {
  if (!activeThreadContextMenuHandler) {
    return false;
  }
  void activeThreadContextMenuHandler(threadId, position, options);
  return true;
}
