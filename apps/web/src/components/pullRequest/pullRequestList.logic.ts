import type {
  GitHubInboxItem,
  GitHubInboxItemKind,
  GitHubViewerInvolvement,
  ProjectId,
  PullRequestActor,
  PullRequestLabel,
  PullRequestSetPinnedInput,
} from "@synara/contracts";
import {
  pullRequestListProjectContexts,
  pullRequestListRepositoryIdentity,
} from "@synara/shared/githubRepository";

import type { GitHubInboxInvolvementFilter } from "~/appSettings";

export type PullRequestListGroupKey =
  | "pinned"
  | "authored"
  | "reviewRequested"
  | "involved"
  | "others"
  | "all";

export interface PullRequestListGroup<T = GitHubInboxItem> {
  key: PullRequestListGroupKey;
  label: string;
  entries: T[];
}

const GROUP_LABELS: Record<PullRequestListGroupKey, string> = {
  pinned: "Pinned",
  authored: "Authored by me",
  reviewRequested: "Needs my review",
  involved: "Involving me",
  others: "Everything else",
  all: "All",
};

const GROUP_ORDER: readonly PullRequestListGroupKey[] = [
  "pinned",
  "authored",
  "reviewRequested",
  "involved",
  "others",
  "all",
];

export interface InboxRelationSource {
  readonly kind?: GitHubInboxItemKind;
  readonly isPinned?: boolean | undefined;
  readonly author: PullRequestActor | null;
  readonly assignees?: ReadonlyArray<PullRequestActor> | undefined;
  readonly viewerReviewRequested?: boolean | undefined;
  readonly viewerInvolvement?: GitHubViewerInvolvement | undefined;
}

export interface InboxViewerRelation {
  authored: boolean;
  assigned: boolean;
  reviewRequested: boolean;
  involved: boolean;
}

function normalizeLogin(login: string | null | undefined): string | null {
  return login?.trim().toLowerCase() || null;
}

export function inboxItemViewerRelation(
  item: InboxRelationSource,
  viewerLogin: string | null | undefined,
): InboxViewerRelation {
  const viewer = normalizeLogin(viewerLogin);
  const isViewer = (actor: PullRequestActor | null) =>
    viewer !== null && normalizeLogin(actor?.login) === viewer;
  const authored = item.viewerInvolvement?.authored === true || isViewer(item.author);
  const assigned =
    item.viewerInvolvement?.assigned === true || (item.assignees ?? []).some(isViewer);
  const reviewRequested = item.kind !== "issue" && item.viewerReviewRequested === true;
  return {
    authored,
    assigned,
    reviewRequested,
    involved: authored || assigned || reviewRequested || item.viewerInvolvement?.involved === true,
  };
}

export function scopeInboxItemsToProjects<T extends GitHubInboxItem>(
  items: ReadonlyArray<T>,
  projectIds: ReadonlyArray<ProjectId>,
): T[] {
  if (projectIds.length === 0) return [...items];
  const selected = new Set(projectIds);
  return items.flatMap((item) => {
    const contexts = pullRequestListProjectContexts(item).filter((context) =>
      selected.has(context.projectId),
    );
    const preferred =
      contexts.find((context) => context.projectId === item.projectId) ?? contexts[0];
    if (!preferred) return [];
    return [
      {
        ...item,
        projectId: preferred.projectId,
        projectTitle: preferred.projectTitle,
        projectContexts: contexts,
        isPinned: contexts.some((context) => context.isPinned),
      },
    ];
  });
}

/** GitHub label colors are untrusted text; only a plain six-digit hex may reach a style. */
export function safeGitHubLabelColor(color: string | null | undefined): string | null {
  return color && /^[0-9a-f]{6}$/i.test(color) ? `#${color}` : null;
}

export function pullRequestListEntryKey(entry: { repository: string; number: number }): string {
  return pullRequestListRepositoryIdentity(entry);
}

export function pullRequestPinToggleInputs(
  entry: Pick<GitHubInboxItem, "projectId" | "repository" | "number" | "isPinned"> & {
    projectTitle?: string;
    projectContexts?: GitHubInboxItem["projectContexts"];
  },
): PullRequestSetPinnedInput[] {
  return pullRequestListProjectContexts(entry)
    .filter((context) => !entry.isPinned || context.isPinned)
    .map((context) => ({
      projectId: context.projectId,
      repository: entry.repository,
      number: entry.number,
      isPinned: !entry.isPinned,
    }));
}

export function filterInboxItemsByInvolvement<T extends InboxRelationSource>(
  items: readonly T[],
  viewerLogin: string | null | undefined,
  involvement: GitHubInboxInvolvementFilter,
): T[] {
  if (involvement === "everything") return [...items];
  return items.filter((item) => inboxItemViewerRelation(item, viewerLogin)[involvement]);
}

export function matchesPullRequestSearchQuery(
  entry: {
    title: string;
    repository: string;
    number: number;
    author: PullRequestActor | null;
    headBranch?: string;
    labels?: ReadonlyArray<PullRequestLabel>;
  },
  normalizedQuery: string,
): boolean {
  if (normalizedQuery.length === 0) return true;
  const labels = (entry.labels ?? []).map((label) => label.name).join(" ");
  return `${entry.title} ${entry.repository} ${entry.headBranch ?? ""} #${entry.number} ${entry.author?.login ?? ""} ${labels}`
    .toLowerCase()
    .includes(normalizedQuery);
}

export function orderPullRequestEntriesPinnedFirst<T extends { isPinned?: boolean | undefined }>(
  entries: readonly T[],
): T[] {
  return [
    ...entries.filter((entry) => entry.isPinned === true),
    ...entries.filter((entry) => entry.isPinned !== true),
  ];
}

export function groupPullRequestEntriesPinnedThenAll<T extends { isPinned?: boolean | undefined }>(
  entries: readonly T[],
): PullRequestListGroup<T>[] {
  const groups: PullRequestListGroup<T>[] = [
    {
      key: "pinned",
      label: GROUP_LABELS.pinned,
      entries: entries.filter((entry) => entry.isPinned === true),
    },
    {
      key: "all",
      label: GROUP_LABELS.all,
      entries: entries.filter((entry) => entry.isPinned !== true),
    },
  ];
  return groups.filter((group) => group.entries.length > 0);
}

export function groupPullRequestEntriesByInvolvement<T extends InboxRelationSource>(
  entries: readonly T[],
  viewerLogin: string | null | undefined,
): PullRequestListGroup<T>[] {
  const buckets: Record<PullRequestListGroupKey, T[]> = {
    pinned: [],
    authored: [],
    reviewRequested: [],
    involved: [],
    others: [],
    all: [],
  };

  for (const entry of entries) {
    if (entry.isPinned === true) {
      buckets.pinned.push(entry);
      continue;
    }
    const relation = inboxItemViewerRelation(entry, viewerLogin);
    if (relation.authored) {
      buckets.authored.push(entry);
    } else if (relation.reviewRequested) {
      buckets.reviewRequested.push(entry);
    } else if (relation.involved) {
      buckets.involved.push(entry);
    } else {
      buckets.others.push(entry);
    }
  }

  return GROUP_ORDER.filter((key) => buckets[key].length > 0).map((key) => ({
    key,
    label: GROUP_LABELS[key],
    entries: buckets[key],
  }));
}
