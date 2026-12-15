import type { ProjectId, ProviderKind, ThreadId } from "@synara/contracts";
import { arrayMove } from "@dnd-kit/sortable";
import { isSidechatThread } from "@synara/shared/sidechatThread";

import { resolveThreadStatusPill } from "./components/Sidebar.logic";
import { resolveSubagentPresentationForThread } from "./lib/subagentPresentation";
import { resolveTabAfterClose } from "./lib/tabStrip";
import type { SidebarThreadSummary, Thread } from "./types";

export interface OpenThreadTab {
  threadId: ThreadId;
  projectId: ProjectId;
  title: string;
  provider: ProviderKind;
  isTerminal: boolean;
  isRunning: boolean;
}

export interface OpenThreadTabSource {
  threadId: ThreadId;
  summary: SidebarThreadSummary | undefined;
  parentThread?: Pick<Thread, "id" | "activities"> | undefined;
  terminalEntryPoint: boolean;
  isPreparingWorktree?: boolean | undefined;
}

// The transitions return the input array untouched when nothing changes, so the store
// can skip no-op writes (and the persist round-trip) by identity.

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

export function canKeepOpenThreadTab(
  summary: SidebarThreadSummary | undefined,
  hasDraft: boolean,
): boolean {
  if (summary) {
    return summary.archivedAt == null && !isSidechatThread(summary);
  }
  return hasDraft;
}

function resolveOpenThreadTab(source: OpenThreadTabSource): OpenThreadTab | null {
  const { summary, parentThread } = source;
  if (summary) {
    return {
      threadId: source.threadId,
      projectId: summary.projectId,
      title: summary.parentThreadId
        ? resolveSubagentPresentationForThread({
            thread: summary,
            threads: parentThread ? [parentThread] : undefined,
          }).fullLabel
        : summary.title,
      provider: summary.session?.provider ?? summary.modelSelection.provider,
      isTerminal: source.terminalEntryPoint,
      isRunning:
        resolveThreadStatusPill({
          thread: summary,
          hasPendingApprovals: summary.hasPendingApprovals,
          hasPendingUserInput: summary.hasPendingUserInput,
          isPreparingWorktree: source.isPreparingWorktree ?? false,
        })?.pulse === true,
    };
  }
  return null;
}

export function buildOpenThreadTabs(input: {
  sources: readonly OpenThreadTabSource[];
  activeThreadId: ThreadId | null;
  projectId?: ProjectId | null | undefined;
}): OpenThreadTab[] {
  return input.sources.flatMap((source) => {
    if (source.threadId !== input.activeThreadId && !canKeepOpenThreadTab(source.summary, false)) {
      return [];
    }
    const tab = resolveOpenThreadTab(source);
    if (!tab || (input.projectId && tab.projectId !== input.projectId)) {
      return [];
    }
    return [tab];
  });
}

export function resolveOpenThreadTabCloseTarget(input: {
  tabs: readonly Pick<OpenThreadTab, "threadId">[];
  closedThreadId: ThreadId;
  activeThreadId: ThreadId | null;
}): { threadId: ThreadId | null } | null {
  if (input.closedThreadId !== input.activeThreadId) {
    return null;
  }
  const closedIndex = input.tabs.findIndex((tab) => tab.threadId === input.closedThreadId);
  const remaining = input.tabs.filter((tab) => tab.threadId !== input.closedThreadId);
  return { threadId: resolveTabAfterClose(remaining, closedIndex)?.threadId ?? null };
}

export interface CloseOpenThreadTabInput {
  tabs: readonly Pick<OpenThreadTab, "threadId">[];
  closedThreadId: ThreadId;
  activeThreadId: ThreadId | null;
  closeTab: (threadId: ThreadId) => void;
  openTab: (threadId: ThreadId) => Promise<unknown>;
  replaceLastTab?: (() => Promise<LastTabReplacement>) | undefined;
  readRouteThreadId: () => string | null;
}

export type LastTabReplacement = { ok: true; leavesRoute: boolean } | { ok: false; error: string };

export type CloseOpenThreadTabResult = { ok: true } | { ok: false; error: string };

export function replaceLastTabWithFreshChat(
  openFreshChat: () => Promise<ThreadId | null>,
): () => Promise<LastTabReplacement> {
  return async () => {
    try {
      const threadId = await openFreshChat();
      return threadId
        ? { ok: true, leavesRoute: true }
        : { ok: false, error: "Unable to prepare a new chat." };
    } catch (error) {
      return {
        ok: false,
        error: error instanceof Error ? error.message : "Unable to prepare a new chat.",
      };
    }
  };
}

/** The active tab closes only once the route moved off it: a guarded navigation (unsaved buffers) keeps the thread on screen. */
export async function closeOpenThreadTab(
  input: CloseOpenThreadTabInput,
): Promise<CloseOpenThreadTabResult> {
  const target = resolveOpenThreadTabCloseTarget(input);
  if (!target) {
    input.closeTab(input.closedThreadId);
    return { ok: true };
  }
  if (target.threadId) {
    await input.openTab(target.threadId);
  } else {
    if (!input.replaceLastTab) {
      return { ok: true };
    }
    const replacement = await input.replaceLastTab();
    if (!replacement.ok) {
      return replacement;
    }
    if (!replacement.leavesRoute) {
      input.closeTab(input.closedThreadId);
      return { ok: true };
    }
  }
  if (input.readRouteThreadId() !== input.closedThreadId) {
    input.closeTab(input.closedThreadId);
  }
  return { ok: true };
}

export type OpenThreadTabCloseScope = "left" | "right" | "others";

export function resolveOpenThreadTabsInCloseScope(
  tabs: readonly Pick<OpenThreadTab, "threadId">[],
  anchorThreadId: ThreadId,
  scope: OpenThreadTabCloseScope,
): ThreadId[] {
  const anchorIndex = tabs.findIndex((tab) => tab.threadId === anchorThreadId);
  if (anchorIndex < 0) {
    return [];
  }
  return tabs
    .filter((_, index) =>
      scope === "left"
        ? index < anchorIndex
        : scope === "right"
          ? index > anchorIndex
          : index !== anchorIndex,
    )
    .map((tab) => tab.threadId);
}

export async function closeOpenThreadTabs(input: {
  closedThreadIds: readonly ThreadId[];
  keptThreadId: ThreadId;
  activeThreadId: ThreadId | null;
  closeTabs: (threadIds: readonly ThreadId[]) => void;
  openTab: (threadId: ThreadId) => Promise<unknown>;
  readRouteThreadId: () => string | null;
}): Promise<void> {
  if (input.activeThreadId !== null && input.closedThreadIds.includes(input.activeThreadId)) {
    await input.openTab(input.keptThreadId);
  }
  const routeThreadId = input.readRouteThreadId();
  const closedThreadIds = input.closedThreadIds.filter((threadId) => threadId !== routeThreadId);
  if (closedThreadIds.length > 0) {
    input.closeTabs(closedThreadIds);
  }
}

/** Each close reads its input when it starts; a second close during navigation must see where it lands. */
export function createOpenThreadTabCloseQueue(): <Result>(
  run: () => Promise<Result>,
) => Promise<Result> {
  let queue: Promise<unknown> = Promise.resolve();
  return (run) => {
    const queued = queue.then(run, run);
    queue = queued.then(
      () => undefined,
      () => undefined,
    );
    return queued;
  };
}
