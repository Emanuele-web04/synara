const listeners = new Set<() => void>();

/** Opens the shortcuts sheet; false when no layout that shows it is mounted. */
export function requestShortcutsDialog(): boolean {
  for (const listener of listeners) listener();
  return listeners.size > 0;
}

export function subscribeShortcutsDialogRequests(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
