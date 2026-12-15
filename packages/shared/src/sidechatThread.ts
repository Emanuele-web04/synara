import type { ThreadSidechatContext } from "@synara/contracts";

export interface SidechatIdentityFields {
  readonly sidechatSourceThreadId?: string | null | undefined;
  readonly sidechatContext?: ThreadSidechatContext | null | undefined;
}

export function isSidechatThread(thread: SidechatIdentityFields): boolean {
  return Boolean(thread.sidechatSourceThreadId) || thread.sidechatContext != null;
}

export function isStandaloneSidechatThread(thread: SidechatIdentityFields): boolean {
  return !thread.sidechatSourceThreadId && thread.sidechatContext != null;
}

export function sidechatContextMatchesGitHubItem(
  context: ThreadSidechatContext | null | undefined,
  item: { readonly repository: string; readonly number: number },
): boolean {
  return (
    context != null &&
    context.kind === "github-item" &&
    context.number === item.number &&
    context.repository.toLowerCase() === item.repository.toLowerCase()
  );
}
