// Tab persistence must not load the sidebar or thread presentation graph.
import type { ThreadId } from "@synara/contracts";
import { arrayMove } from "@dnd-kit/sortable";

// The transitions return the input array untouched when nothing changes, so the store
// can skip no-op writes (and the persist round-trip) by identity.

/** Opening a thread that already has a tab keeps its position; a new one goes last. */
export function addOpenThreadTab(
  threadIds: readonly ThreadId[],
  threadId: ThreadId,
): readonly ThreadId[] {
  return threadIds.includes(threadId) ? threadIds : [...threadIds, threadId];
}

export function removeOpenThreadTab(
  threadIds: readonly ThreadId[],
  threadId: ThreadId,
): readonly ThreadId[] {
  return threadIds.includes(threadId)
    ? threadIds.filter((candidate) => candidate !== threadId)
    : threadIds;
}

/**
 * Drops a dragged tab onto another tab's slot in the full open list, retaining hidden
 * tabs and their relative order.
 */
export function moveOpenThreadTab(
  threadIds: readonly ThreadId[],
  threadId: ThreadId,
  overThreadId: ThreadId,
): readonly ThreadId[] {
  const fromIndex = threadIds.indexOf(threadId);
  const toIndex = threadIds.indexOf(overThreadId);
  return fromIndex < 0 || toIndex < 0 || fromIndex === toIndex
    ? threadIds
    : arrayMove([...threadIds], fromIndex, toIndex);
}

export function pruneOpenThreadTabs(
  threadIds: readonly ThreadId[],
  isKept: (threadId: ThreadId) => boolean,
): readonly ThreadId[] {
  const kept = threadIds.filter(isKept);
  return kept.length === threadIds.length ? threadIds : kept;
}

export function normalizeOpenThreadTabIds(input: unknown): ThreadId[] {
  if (!Array.isArray(input)) return [];
  const seen = new Set<string>();
  const threadIds: ThreadId[] = [];
  for (const candidate of input) {
    if (typeof candidate !== "string") continue;
    const threadId = candidate.trim();
    if (threadId.length === 0 || seen.has(threadId)) continue;
    seen.add(threadId);
    threadIds.push(threadId as ThreadId);
  }
  return threadIds;
}
