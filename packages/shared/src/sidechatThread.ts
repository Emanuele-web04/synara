import type { ThreadSidechatContext } from "@synara/contracts";

export interface SidechatIdentityFields {
  readonly sidechatSourceThreadId?: string | null | undefined;
  readonly sidechatContext?: ThreadSidechatContext | null | undefined;
}

export function isSidechatThread(thread: SidechatIdentityFields): boolean {
  return Boolean(thread.sidechatSourceThreadId) || thread.sidechatContext != null;
}

/** A sidechat with no source thread: nothing to import, inherit, or return to. */
export function isStandaloneSidechatThread(thread: SidechatIdentityFields): boolean {
  return !thread.sidechatSourceThreadId && thread.sidechatContext != null;
}

/** GitHub numbers pull requests and issues from one sequence, so repository + number is enough. */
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
