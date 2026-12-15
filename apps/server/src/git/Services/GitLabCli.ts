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

export interface GitLabIssueData {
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
  readonly truncated: boolean;
}

export interface GitLabCliShape {
  readonly listIssues: (input: {
    readonly project: GitLabProjectRef;
    readonly state: GitHubInboxState;
    readonly sort: GitHubInboxSort;
  }) => Effect.Effect<GitLabIssueList, GitLabCliError>;
  readonly getIssue: (input: {
    readonly project: GitLabProjectRef;
    readonly number: number;
  }) => Effect.Effect<GitLabIssueData, GitLabCliError>;
  readonly isAuthenticatedHost: (input: { readonly host: string }) => Effect.Effect<boolean>;
}

export class GitLabCli extends ServiceMap.Service<GitLabCli, GitLabCliShape>()(
  "synara/git/Services/GitLabCli",
) {}
