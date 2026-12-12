/**
 * Routes an approval decision that arrives on the app's shared channel (the RPC
 * every provider and Computer approval already uses) into the code-mode run
 * waiting on it. The handler is registered by the RPC layer that owns the
 * service; with no code-mode run waiting, the caller reports the prompt expired,
 * exactly as it does for a Computer prompt.
 */
export type CodeModeApprovalResolver = (
  requestId: string,
  decision: "accept" | "decline",
  /** The conversation the decision was taken in; a run raised in a thread refuses another. */
  threadId: string | null,
) => Promise<boolean>;

let resolver: CodeModeApprovalResolver | null = null;

export function setCodeModeApprovalResolver(next: CodeModeApprovalResolver | null): () => void {
  resolver = next;
  return () => {
    if (resolver === next) resolver = null;
  };
}

export function resolveCodeModeApproval(
  requestId: string,
  decision: "accept" | "decline",
  threadId: string | null = null,
): Promise<boolean> | null {
  return resolver ? resolver(requestId, decision, threadId) : null;
}
