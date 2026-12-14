// FILE: PullRequestSummaryTab.tsx
// Purpose: The Summary body of a GitHub item's detail, in the chat dock and on the code review
//          page alike: the description as markdown, then the comments with their composer. The
//          header and info card come from GitHubItemHeader and GitHubItemInfo; the detail query,
//          actions, and tab switching stay in the detail panels.
// Layer: Pull request presentation
// Exports: PullRequestPageSummary, GitHubItemPageSummary, GitHubItemComments

import type { PullRequestComment, PullRequestDetail } from "@synara/contracts";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { ReactNode } from "react";

import { pullRequestCommentMutationOptions } from "~/lib/pullRequestReactQuery";
import { PullRequestCommentCard } from "./PullRequestCommentCard";
import {
  PullRequestCommentComposer,
  type GitHubCommentMutation,
  type GitHubCommentTarget,
} from "./PullRequestCommentComposer";
import { PullRequestMarkdown } from "./PullRequestMarkdown";
import { PullRequestDisclosureSection } from "./PullRequestDisclosureSection";
import { PullRequestWarningNote } from "./PullRequestWarningNote";
import { PR_BODY_TEXT_CLASS_NAME } from "./pullRequestText";
import { cn } from "~/lib/utils";
import { useTranslation } from "~/i18n";

/**
 * The Summary body on the code review page, the same for pull requests and issues: the
 * description as plain markdown, then the comments. The facts (branch, reviewers, checks,
 * assignees) are the page's info column instead.
 */
export function GitHubItemPageSummary({
  body,
  workspaceRoot,
  commentCount,
  children,
}: {
  body: string;
  workspaceRoot: string;
  commentCount: number;
  /** The comments section's content, usually a GitHubItemComments. */
  children: ReactNode;
}) {
  const { t } = useTranslation();

  return (
    <div>
      <PullRequestMarkdown
        text={body}
        fallback="_No description provided._"
        cwd={workspaceRoot}
        appearance="page"
      />
      <div className="mt-6">
        <PullRequestDisclosureSection flush label={t("git:comments")} count={commentCount}>
          {children}
        </PullRequestDisclosureSection>
      </div>
    </div>
  );
}

/** A GitHub item's comments, oldest first (the last two open), then the comment composer. */
export function GitHubItemComments({
  comments,
  itemUrl,
  workspaceRoot,
  warning,
  target,
  mutation,
}: {
  comments: ReadonlyArray<PullRequestComment>;
  itemUrl: string;
  workspaceRoot: string;
  /** Why some comments are missing, when they are. */
  warning: string | null;
  target: GitHubCommentTarget;
  mutation: GitHubCommentMutation;
}) {
  const { t } = useTranslation();

  return (
    <div className="space-y-2">
      {warning ? <PullRequestWarningNote>{warning}</PullRequestWarningNote> : null}
      {comments.length === 0 ? (
        <p className={cn(PR_BODY_TEXT_CLASS_NAME, "py-4 text-center text-muted-foreground")}>
          {t("git:noComments")}
        </p>
      ) : (
        <div>
          {comments.map((comment, index) => (
            <PullRequestCommentCard
              key={comment.id}
              comment={comment}
              prUrl={itemUrl}
              workspaceRoot={workspaceRoot}
              defaultOpen={index >= comments.length - 2}
            />
          ))}
        </div>
      )}
      <PullRequestCommentComposer target={target} mutation={mutation} />
    </div>
  );
}

function PullRequestComments({ detail }: { detail: PullRequestDetail }) {
  const commentMutation = usePullRequestCommentMutation();
  return (
    <GitHubItemComments
      comments={detail.comments}
      itemUrl={detail.url}
      workspaceRoot={detail.workspaceRoot}
      warning={
        detail.commentsIncomplete
          ? "Some unresolved review comments could not be loaded. Check GitHub for the complete review."
          : detail.commentsTruncated
            ? "More unresolved review comments may be available on GitHub."
            : null
      }
      target={detail}
      mutation={commentMutation}
    />
  );
}

/** The pull request's Summary body on the code review page. */
export function PullRequestPageSummary({ detail }: { detail: PullRequestDetail }) {
  return (
    <GitHubItemPageSummary
      body={detail.body}
      workspaceRoot={detail.workspaceRoot}
      commentCount={detail.comments.length}
    >
      <PullRequestComments detail={detail} />
    </GitHubItemPageSummary>
  );
}

function usePullRequestCommentMutation() {
  const queryClient = useQueryClient();
  return useMutation(pullRequestCommentMutationOptions(queryClient));
}
