import type { Mate, SpaceId, ThreadId } from "@synara/contracts";

import type { ThreadStatusPill } from "../components/Sidebar.logic";
import {
  resolveActivityPriorityTier,
  resolveActivityRecencyMs,
} from "../components/SidebarActivityView.logic";
import {
  matchSidebarSearchThreads,
  type SidebarSearchServerThreadMatch,
} from "../components/SidebarSearchPalette.logic";
import { orderedMates } from "../mates/matesState.logic";
import type { Project, SidebarThreadSummary } from "../types";

export interface QuickChatThread {
  readonly summary: SidebarThreadSummary;
  readonly status: ThreadStatusPill | null;
  readonly pinned: boolean;
  /** Null for a chat in no project; the sidebar lists those under Chats. */
  readonly project: Project | null;
  readonly projectName: string;
  /** The Space of a project, or what else the chat lives in (a hub); empty when it is in none. */
  readonly placeName: string;
}

export type QuickChatTarget =
  | { readonly kind: "new" }
  | { readonly kind: "mate"; readonly mate: Mate }
  | {
      readonly kind: "thread";
      readonly thread: QuickChatThread;
      readonly snippet?: string | undefined;
    };

export type QuickChatTargetGroup = { readonly targets: readonly QuickChatTarget[] } & (
  | { readonly kind: "new" | "mates" | "pinned" | "chats" }
  | { readonly kind: "project"; readonly project: Project }
);

const CHATS_PER_PROJECT = 6;
const SEARCH_LIMIT = 30;

const ACTIVE_RANK = { waiting: 0, working: 1, unread: 2 } as const;
const IDLE_RANK = 3;

function threadRank({ status }: QuickChatThread): number {
  const tier = resolveActivityPriorityTier(status);
  return tier === null ? IDLE_RANK : ACTIVE_RANK[tier];
}

const byActivity = (left: QuickChatThread, right: QuickChatThread) =>
  threadRank(left) - threadRank(right) ||
  resolveActivityRecencyMs(right.summary) - resolveActivityRecencyMs(left.summary);

export function quickChatNeedsYou(threads: readonly QuickChatThread[]): boolean {
  return threads.some((thread) => threadRank(thread) === ACTIVE_RANK.waiting);
}

export function matesInOrder(mates: readonly Mate[]): Mate[] {
  const { main, pinned, others } = orderedMates(mates);
  return [...(main ? [main] : []), ...pinned, ...others];
}

const words = (text: string) => text.toLowerCase().split(/\s+/).filter(Boolean);

const includesAll = (text: string, tokens: readonly string[]) => {
  const haystack = text.toLowerCase();
  return tokens.every((token) => haystack.includes(token));
};

function searchThreads(
  threads: readonly QuickChatThread[],
  query: string,
  messageMatches: ReadonlyMap<string, SidebarSearchServerThreadMatch> | undefined,
): QuickChatTarget[] {
  const threadById = new Map<string, QuickChatThread>(
    threads.map((thread) => [thread.summary.id, thread]),
  );
  const matches = matchSidebarSearchThreads(
    threads.map(({ summary, projectName, placeName }) => ({
      id: summary.id,
      title: summary.title,
      projectId: summary.projectId,
      projectName,
      projectRemoteName: projectName,
      spaceName: placeName,
      provider: summary.modelSelection.provider,
      createdAt: summary.createdAt,
      updatedAt: summary.latestHumanMessageAt ?? summary.createdAt,
      messages: [],
    })),
    query,
    SEARCH_LIMIT,
    messageMatches,
  );
  const found = new Set(matches.map(({ thread }) => thread.id));
  const tokens = words(query);
  // "website plan" finds the chat "Plan" in the project "Website".
  const acrossNames = threads.filter(
    ({ summary, projectName, placeName }) =>
      !found.has(summary.id) && includesAll(`${summary.title} ${projectName} ${placeName}`, tokens),
  );
  const activeFirst = (group: readonly QuickChatThread[]) =>
    group.toSorted((left, right) => threadRank(left) - threadRank(right));
  const matchedBy = (kind: string) =>
    matches.filter(({ matchKind }) => matchKind === kind).map(({ thread }) => thread.id);
  const pick = (ids: readonly string[]) => ids.map((id) => threadById.get(id)!);
  const snippetById = new Map(matches.map(({ thread, snippet }) => [thread.id, snippet]));
  return [
    ...activeFirst(pick(matchedBy("title"))),
    ...activeFirst(acrossNames),
    ...activeFirst(pick(matchedBy("project"))),
    ...pick(matchedBy("message")),
  ]
    .slice(0, SEARCH_LIMIT)
    .map((thread) => ({
      kind: "thread",
      thread,
      snippet: snippetById.get(thread.summary.id) ?? undefined,
    }));
}

const toTarget = (thread: QuickChatThread): QuickChatTarget => ({ kind: "thread", thread });

/**
 * The chats behind the mates, as the sidebar has them: pinned, then the projects of one Space,
 * then the hubs, whatever needs you first. A query searches all of them.
 */
export function groupQuickChatTargets(input: {
  readonly threads: readonly QuickChatThread[];
  readonly mates: readonly Mate[];
  readonly currentThreadId: ThreadId;
  /** Undefined without Spaces. */
  readonly spaceId?: SpaceId | null | undefined;
  readonly query: string;
  readonly newChatLabel: string;
  readonly messageMatches?: ReadonlyMap<string, SidebarSearchServerThreadMatch> | undefined;
}): QuickChatTargetGroup[] {
  const threads = input.threads.filter(({ summary }) => summary.id !== input.currentThreadId);
  const tokens = words(input.query);
  const newChat: QuickChatTargetGroup = { kind: "new", targets: [{ kind: "new" }] };

  if (tokens.length > 0) {
    const chats = searchThreads(threads, input.query, input.messageMatches);
    // A role is a sentence, so its words only count when no chat has them.
    const mateText = (mate: Mate) => (chats.length ? mate.name : `${mate.name} ${mate.role}`);
    const mates: QuickChatTarget[] = matesInOrder(input.mates)
      .filter((mate) => mate.threadId !== input.currentThreadId)
      .filter((mate) => includesAll(mateText(mate), tokens))
      .map((mate) => ({ kind: "mate", mate }));
    return withoutEmpty([
      { kind: "mates", targets: mates },
      ...(includesAll(input.newChatLabel, tokens) ? [newChat] : []),
      { kind: "chats", targets: chats },
    ]);
  }

  const ordered = threads.toSorted(byActivity);
  const inNoProject: QuickChatThread[] = [];
  const projects = new Map<Project, QuickChatThread[]>();
  const hubs = new Map<Project, QuickChatThread[]>();
  for (const thread of ordered) {
    if (thread.pinned) continue;
    const { project } = thread;
    if (!project) {
      inNoProject.push(thread);
      continue;
    }
    const isHub = project.kind === "group";
    const elsewhere = input.spaceId !== undefined && (project.spaceId ?? null) !== input.spaceId;
    if (!isHub && elsewhere) continue;
    const byProject = isHub ? hubs : projects;
    const chats = byProject.get(project);
    if (chats) chats.push(thread);
    else byProject.set(project, [thread]);
  }
  return withoutEmpty([
    newChat,
    { kind: "pinned", targets: ordered.filter(({ pinned }) => pinned).map(toTarget) },
    ...[...projects, ...hubs].map(
      ([project, chats]): QuickChatTargetGroup => ({
        kind: "project",
        project,
        targets: chats.slice(0, CHATS_PER_PROJECT).map(toTarget),
      }),
    ),
    { kind: "chats", targets: inNoProject.slice(0, CHATS_PER_PROJECT).map(toTarget) },
  ]);
}

const withoutEmpty = (groups: QuickChatTargetGroup[]) =>
  groups.filter(({ targets }) => targets.length > 0);
