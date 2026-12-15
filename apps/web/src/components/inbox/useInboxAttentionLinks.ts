// FILE: useInboxAttentionLinks.ts
// Purpose: What waits on the user outside threads, for both Inbox views: pull requests that
//          ask for their review and automation runs left to check.
// Layer: Inbox hooks
// Exports: useInboxAttentionLinks, InboxReviewRequests

import { useQuery } from "@tanstack/react-query";

import { useAppSettings } from "~/appSettings";
import { githubInboxReviewBadgeQueryOptions } from "~/lib/pullRequestReactQuery";
import { ensureNativeApi } from "~/nativeApi";
import { automationAttentionCount, automationQueryKey } from "~/routes/-automations.shared";
import { useStore } from "~/store";
import { resolvePullRequestReviewBadge, type SidebarActionBadge } from "../Sidebar.logic";

/** Pull requests waiting on the user's review, as the rail badge shows them ("3+"). */
export interface InboxReviewRequests {
  readonly count: number;
  readonly badge: SidebarActionBadge;
}

export function useInboxAttentionLinks(enabled: boolean): {
  readonly reviewRequests: InboxReviewRequests | null;
  readonly automationAttention: number;
} {
  const { settings } = useAppSettings();
  const hasGitHubProject = useStore((store) =>
    store.projects.some((project) => project.kind === "project"),
  );
  // Only asked when there is a GitHub-backed project to ask about.
  const reviewRequestQuery = useQuery({
    ...githubInboxReviewBadgeQueryOptions(settings.githubInboxSort),
    enabled: enabled && hasGitHubProject,
  });
  // Shares the ["automations"] cache the sidebar keeps live.
  const automationsQuery = useQuery({
    queryKey: automationQueryKey,
    queryFn: () => ensureNativeApi().automation.list({}),
    enabled,
  });
  const badge = resolvePullRequestReviewBadge(reviewRequestQuery.data);
  return {
    reviewRequests:
      badge && reviewRequestQuery.data ? { count: reviewRequestQuery.data.count, badge } : null,
    automationAttention: automationsQuery.data
      ? automationAttentionCount(automationsQuery.data.runs)
      : 0,
  };
}
