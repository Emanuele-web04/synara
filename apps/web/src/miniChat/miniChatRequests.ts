import type { DesktopMiniChatOpenRequest, ThreadId } from "@synara/contracts";

type Listener = (request: DesktopMiniChatOpenRequest) => void;

const listeners = new Set<Listener>();

function request(next: DesktopMiniChatOpenRequest): void {
  for (const listener of listeners) listener(next);
}

export function popOutThreadInMiniChat(threadId: ThreadId): void {
  request({ kind: "thread", threadId });
}

export function openNewMiniChat(): void {
  request({ kind: "new" });
}

export function onMiniChatRequest(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
