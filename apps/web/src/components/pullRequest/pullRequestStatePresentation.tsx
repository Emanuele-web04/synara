import type { GitHubIssueState, GitHubIssueStateReason } from "@synara/contracts";

import {
  GitMergeConflictIcon,
  GitMergedSimpleIcon,
  GitPullRequestClosedIcon,
  GitPullRequestDraftIcon,
  GitPullRequestIcon,
  IssueClosedIcon,
  IssueNotPlannedIcon,
  IssueOpenedIcon,
  type LucideIcon,
} from "~/lib/icons";

import { cn } from "~/lib/utils";

export interface PrStatePresentation {
  label: "PR open" | "PR closed" | "PR merged" | "PR draft" | "PR has conflicts";
  colorClass: string;
  iconKind: "pull-request" | "draft" | "pull-request-closed" | "merged-simple" | "merge-conflict";
}

export const PR_STATE_PRESENTATION_ICONS: Record<PrStatePresentation["iconKind"], LucideIcon> = {
  "pull-request": GitPullRequestIcon,
  draft: GitPullRequestDraftIcon,
  "pull-request-closed": GitPullRequestClosedIcon,
  "merged-simple": GitMergedSimpleIcon,
  "merge-conflict": GitMergeConflictIcon,
};

/** Draft and mergeability are optional because persisted lastKnownPr entries written earlier lack them. */
export function resolvePrStatePresentation(pr: {
  state: "open" | "closed" | "merged";
  isDraft?: boolean | undefined;
  mergeability?: "mergeable" | "conflicting" | "unknown" | undefined;
}): PrStatePresentation {
  if (pr.state === "open") {
    if (pr.isDraft === true) {
      return {
        label: "PR draft",
        colorClass: "text-status-neutral",
        iconKind: "draft",
      };
    }
    if (pr.mergeability === "conflicting") {
      return {
        label: "PR has conflicts",
        colorClass: "text-status-failure",
        iconKind: "merge-conflict",
      };
    }
    return {
      label: "PR open",
      colorClass: "text-status-open",
      iconKind: "pull-request",
    };
  }
  if (pr.state === "closed") {
    return {
      label: "PR closed",
      colorClass: "text-status-neutral",
      iconKind: "pull-request-closed",
    };
  }
  return {
    label: "PR merged",
    colorClass: "text-status-merged",
    iconKind: "merged-simple",
  };
}

export interface IssueStatePresentation {
  label: "Issue open" | "Issue closed" | "Issue not planned";
  shortLabel: "Open" | "Closed" | "Not planned";
  colorClass: string;
  iconKind: "issue-opened" | "issue-closed" | "issue-not-planned";
}

export const ISSUE_STATE_PRESENTATION_ICONS: Record<
  IssueStatePresentation["iconKind"],
  LucideIcon
> = {
  "issue-opened": IssueOpenedIcon,
  "issue-closed": IssueClosedIcon,
  "issue-not-planned": IssueNotPlannedIcon,
};

export function resolveIssueStatePresentation(issue: {
  state: GitHubIssueState;
  stateReason: GitHubIssueStateReason | null;
}): IssueStatePresentation {
  if (issue.state === "open") {
    return {
      label: "Issue open",
      shortLabel: "Open",
      colorClass: "text-status-open",
      iconKind: "issue-opened",
    };
  }
  if (issue.stateReason === "not-planned" || issue.stateReason === "duplicate") {
    return {
      label: "Issue not planned",
      shortLabel: "Not planned",
      colorClass: "text-status-neutral",
      iconKind: "issue-not-planned",
    };
  }
  return {
    label: "Issue closed",
    shortLabel: "Closed",
    colorClass: "text-status-merged",
    iconKind: "issue-closed",
  };
}

export function PullRequestConflictIcon({ className }: { className?: string }) {
  const presentation = resolvePrStatePresentation({ state: "open", mergeability: "conflicting" });
  const Icon = PR_STATE_PRESENTATION_ICONS[presentation.iconKind];
  return <Icon aria-hidden className={cn("shrink-0", presentation.colorClass, className)} />;
}

export const PR_STATE_LABEL_KEYS: Record<PrStatePresentation["label"], string> = {
  "PR open": "git:pr_open",
  "PR closed": "git:pr_closed",
  "PR merged": "git:pr_merged",
  "PR draft": "git:pRDraft",
  "PR has conflicts": "git:pRHasConflicts",
};

export const ISSUE_STATE_LABEL_KEYS: Record<IssueStatePresentation["label"], string> = {
  "Issue open": "git:issueOpen",
  "Issue closed": "git:issueClosed",
  "Issue not planned": "git:issueNotPlanned",
};

export const ISSUE_STATE_SHORT_LABEL_KEYS: Record<IssueStatePresentation["shortLabel"], string> = {
  Open: "onboarding:notification_open",
  Closed: "chat:closed",
  "Not planned": "git:notPlanned",
};
