import type { ThreadId } from "@synara/contracts";

/** Eviction runs only from retention entries, so detail owned by neither a lease nor retention is never freed. */
export function canApplyThreadSnapshot(input: {
  readonly threadId: ThreadId;
  readonly leasedThreadIds: ReadonlySet<ThreadId>;
}): boolean {
  return input.leasedThreadIds.has(input.threadId);
}

export function selectOrphanedThreadDetailIds(input: {
  readonly releasedThreadIds: readonly ThreadId[];
  readonly isRetained: (threadId: ThreadId) => boolean;
  readonly keptThreadIds?: ReadonlySet<ThreadId> | undefined;
}): ThreadId[] {
  const orphaned = new Set<ThreadId>();
  for (const threadId of input.releasedThreadIds) {
    if (input.keptThreadIds?.has(threadId) || input.isRetained(threadId)) {
      continue;
    }
    orphaned.add(threadId);
  }
  return [...orphaned];
}
