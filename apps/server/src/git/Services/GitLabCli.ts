import type {
  GitHubInboxSort,
  GitHubInboxState,
  PullRequestActor,
  PullRequestLabel,
} from "@synara/contracts";
import type { GitLabProjectRef } from "@synara/shared/gitlabRepository";
import { ServiceMap } from "effect";
import type { Effect } from "effect";

import type { GitLabCliError } from "../Errors.ts";

/** One GitLab issue as `glab` reports it, normalized to the inbox's issue fields. */
export interface GitLabIssueData {
  /** The project-scoped `iid`, which GitLab shows as `#12`. */
  readonly number: number;
  readonly title: string;
  readonly url: string;
  readonly author: PullRequestActor | null;
  readonly state: "open" | "closed";
  readonly labels: ReadonlyArray<PullRequestLabel>;
  readonly assignees: ReadonlyArray<PullRequestActor>;
  readonly commentCount: number;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly closedAt: string | null;
  readonly body: string;
}

export interface GitLabIssueList {
  readonly issues: ReadonlyArray<GitLabIssueData>;
  /** The project has more issues in this state than one page returned. */
  readonly truncated: boolean;
}

/**
 * Read-only GitLab access through `glab`, so Synara stores no GitLab tokens. Every command names
 * its host, so GitLab.com and self-hosted instances use whatever `glab auth login` configured.
 */
export interface GitLabCliShape {
  readonly listIssues: (input: {
    readonly cwd: string;
    readonly project: GitLabProjectRef;
    readonly state: GitHubInboxState;
    readonly sort: GitHubInboxSort;
  }) => Effect.Effect<GitLabIssueList, GitLabCliError>;
  readonly getIssue: (input: {
    readonly cwd: string;
    readonly project: GitLabProjectRef;
    readonly number: number;
  }) => Effect.Effect<GitLabIssueData, GitLabCliError>;
  /** True when `glab` is signed in to the host, which marks a self-hosted host without
   * "gitlab" in its name as GitLab. Never fails: a missing `glab` is simply false. */
  readonly isAuthenticatedHost: (input: {
    readonly cwd: string;
    readonly host: string;
  }) => Effect.Effect<boolean>;
}

export class GitLabCli extends ServiceMap.Service<GitLabCli, GitLabCliShape>()(
  "synara/git/Services/GitLabCli",
) {}
