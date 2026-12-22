import type { ThreadId } from "@synara/contracts";
import { create } from "zustand";

export interface ComposerActionRequest {
  readonly threadId: ThreadId;
  readonly paneScopeId: string;
  readonly action:
    | { readonly kind: "send"; readonly text: string }
    | { readonly kind: "interrupt" };
}

export const useComposerActionRequestStore = create<{
  requestsByThreadId: Record<string, ComposerActionRequest>;
}>(() => ({ requestsByThreadId: {} }));

export function requestComposerAction(request: ComposerActionRequest): boolean {
  const { requestsByThreadId } = useComposerActionRequestStore.getState();
  if (requestsByThreadId[request.threadId]) return false;
  useComposerActionRequestStore.setState({
    requestsByThreadId: { ...requestsByThreadId, [request.threadId]: request },
  });
  return true;
}

export function takeComposerActionRequest(
  request: ComposerActionRequest,
  paneScopeId: string,
): boolean {
  const state = useComposerActionRequestStore.getState();
  if (request.paneScopeId !== paneScopeId || state.requestsByThreadId[request.threadId] !== request)
    return false;
  const requestsByThreadId = { ...state.requestsByThreadId };
  delete requestsByThreadId[request.threadId];
  useComposerActionRequestStore.setState({ requestsByThreadId });
  return true;
}
