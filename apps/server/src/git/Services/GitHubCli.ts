import { ServiceMap } from "effect";
import type { Effect } from "effect";
import type {
  GitHubInboxState,
  GitHubInboxSort,
  GitHubIssueState,
  GitHubIssueStateReason,
  GitPullRequestCheck,
  GitPullRequestComment,
  PullRequestActor,
  PullRequestCheck,
  PullRequestComment,
  PullRequestCommit,
  PullRequestLabel,
  PullRequestMergeCapabilities,
  PullRequestMergeMethod,
  PullRequestStack,
  PullRequestStackSummary,
  PullRequestState,
} from "@synara/contracts";

import type { ProcessRunResult } from "../../processRunner";
import type { GitHubCliError } from "../Errors.ts";

/** `mergeable` is computed lazily (UNKNOWN while recomputing), so list calls pay extra API cost; first suspect if status polling is slow. */
export const PULL_REQUEST_SUMMARY_JSON_FIELDS =
  "number,title,url,baseRefName,headRefName,state,mergedAt,isDraft,mergeable,additions,deletions,changedFiles,isCrossRepository,headRepository,headRepositoryOwner,updatedAt";

export interface GitHubPullRequestSummary {
  readonly number: number;
  readonly title: string;
  readonly url: string;
  readonly baseRefName: string;
  readonly headRefName: string;
  readonly state?: "open" | "closed" | "merged";
  readonly isDraft?: boolean;
  readonly mergeability?: "mergeable" | "conflicting" | "unknown";
  readonly additions?: number | null;
  readonly deletions?: number | null;
  readonly changedFiles?: number | null;
  readonly isCrossRepository?: boolean;
  readonly headRepositoryNameWithOwner?: string | null;
  readonly headRepositoryOwnerLogin?: string | null;
  readonly updatedAt?: string | null;
}

export interface GitHubRepositoryCloneUrls {
  readonly nameWithOwner: string;
  readonly url: string;
  readonly sshUrl: string;
}

export interface GitHubPullRequestReviewCommentsResult {
  readonly comments: ReadonlyArray<GitPullRequestComment>;
  readonly truncated: boolean;
}

export interface GitHubPullRequestListItem {
  readonly number: number;
  readonly title: string;
  readonly url: string;
  readonly author: PullRequestActor | null;
  readonly headBranch: string;
  readonly baseBranch: string;
  readonly state: PullRequestState;
  readonly isDraft: boolean;
  readonly additions: number;
  readonly deletions: number;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly reviewDecision: string | null;
  readonly reviewRequestLogins: ReadonlyArray<string>;
  readonly labels: ReadonlyArray<PullRequestLabel>;
  readonly mergeability: "mergeable" | "conflicting" | "unknown";
  readonly stack: PullRequestStackSummary | null;
}

export interface GitHubInboxPullRequest extends GitHubPullRequestListItem {
  readonly commentCount: number;
  readonly assignees: ReadonlyArray<PullRequestActor>;
}

export interface GitHubInboxIssue {
  readonly number: number;
  readonly title: string;
  readonly url: string;
  readonly author: PullRequestActor | null;
  readonly state: GitHubIssueState;
  readonly stateReason: GitHubIssueStateReason | null;
  readonly labels: ReadonlyArray<PullRequestLabel>;
  readonly assignees: ReadonlyArray<PullRequestActor>;
  readonly commentCount: number;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly closedAt: string | null;
}

export type GitHubInboxRemoteItem =
  | { readonly kind: "pullRequest"; readonly item: GitHubInboxPullRequest }
  | { readonly kind: "issue"; readonly item: GitHubInboxIssue };

export interface GitHubGraphQlRateLimit {
  readonly cost: number;
  readonly remaining: number;
  readonly resetAt: string;
}

export interface GitHubRepositoryInboxSnapshot {
  readonly viewer: string;
  readonly pullRequests: ReadonlyArray<GitHubInboxPullRequest>;
  readonly issues: ReadonlyArray<GitHubInboxIssue>;
  readonly truncatedPullRequests: boolean;
  readonly truncatedIssues: boolean;
  readonly totalPullRequests: number;
  readonly totalIssues: number;
  readonly involvedNumbers: ReadonlyArray<number>;
  readonly reviewRequestedNumbers: ReadonlyArray<number>;
  readonly reviewRequestedCount: number;
  readonly rateLimit: GitHubGraphQlRateLimit | null;
}

export type GitHubRepositoryInboxLists = Omit<GitHubRepositoryInboxSnapshot, "involvedNumbers">;

export interface GitHubRepositoryInboxInvolvement {
  readonly items: ReadonlyArray<GitHubInboxRemoteItem>;
  readonly involvedNumbers: ReadonlyArray<number>;
  readonly rateLimit: GitHubGraphQlRateLimit | null;
}

export type GitHubRepositoryChangeProbe =
  | { readonly changed: false }
  | { readonly changed: true; readonly etag: string | null };

export type GitHubRepositoryInboxLookup =
  | { readonly _tag: "found"; readonly item: GitHubInboxRemoteItem }
  | { readonly _tag: "not-found" };

export interface GitHubIssueDetailData extends GitHubInboxIssue {
  readonly body: string;
  readonly comments: ReadonlyArray<PullRequestComment>;
  readonly commentsTruncated: boolean;
}

export interface GitHubPullRequestDetailData {
  readonly number: number;
  readonly title: string;
  readonly body: string;
  readonly url: string;
  readonly author: PullRequestActor | null;
  readonly state: PullRequestState;
  readonly isDraft: boolean;
  readonly mergeable: string | null;
  readonly mergeability: "mergeable" | "conflicting" | "unknown";
  readonly mergeStateStatus: string | null;
  readonly reviewDecision: string | null;
  readonly additions: number;
  readonly deletions: number;
  readonly changedFiles: number;
  readonly headBranch: string;
  readonly baseBranch: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly mergedAt: string | null;
  readonly closedAt: string | null;
  readonly maintainerCanModify: boolean;
  readonly reviewers: ReadonlyArray<PullRequestActor>;
  readonly labels: ReadonlyArray<PullRequestLabel>;
  readonly checks: ReadonlyArray<PullRequestCheck>;
  readonly comments: ReadonlyArray<PullRequestComment>;
  readonly commits: ReadonlyArray<PullRequestCommit>;
}

export interface GitHubCliShape {
  readonly withRead: <A, E, R>(
    effect: Effect.Effect<A, E, R>,
  ) => Effect.Effect<A, E | GitHubCliError, R>;

  readonly execute: (input: {
    readonly cwd: string;
    readonly args: ReadonlyArray<string>;
    readonly timeoutMs?: number;
    readonly maxBufferBytes?: number;
    readonly outputMode?: "error" | "truncate";
    readonly allowNonZeroExit?: boolean;
    readonly stdin?: string;
    readonly env?: NodeJS.ProcessEnv;
    readonly onStdoutChunk?: (chunk: string) => void;
    readonly onStderrChunk?: (chunk: string) => void;
  }) => Effect.Effect<ProcessRunResult, GitHubCliError>;

  readonly getViewerLogin: (input: {
    readonly cwd: string;
  }) => Effect.Effect<string, GitHubCliError>;

  readonly listRepositoryInbox: (input: {
    readonly cwd: string;
    readonly repository: string;
    readonly state: GitHubInboxState;
    readonly sort?: GitHubInboxSort;
  }) => Effect.Effect<GitHubRepositoryInboxLists, GitHubCliError>;

  readonly listRepositoryInboxInvolvement: (input: {
    readonly cwd: string;
    readonly repository: string;
    readonly state: GitHubInboxState;
    readonly sort?: GitHubInboxSort;
  }) => Effect.Effect<GitHubRepositoryInboxInvolvement, GitHubCliError>;

  readonly probeRepositoryInboxChanges: (input: {
    readonly cwd: string;
    readonly repository: string;
    readonly etag: string | null;
  }) => Effect.Effect<GitHubRepositoryChangeProbe, GitHubCliError>;

  readonly getRepositoryInboxItems: (input: {
    readonly cwd: string;
    readonly repository: string;
    readonly numbers: ReadonlyArray<number>;
  }) => Effect.Effect<ReadonlyMap<number, GitHubRepositoryInboxLookup>, GitHubCliError>;

  readonly getIssueDetail: (input: {
    readonly cwd: string;
    readonly repository: string;
    readonly number: number;
  }) => Effect.Effect<GitHubIssueDetailData, GitHubCliError>;

  readonly commentOnIssue: (input: {
    readonly cwd: string;
    readonly repository: string;
    readonly number: number;
    readonly body: string;
  }) => Effect.Effect<void, GitHubCliError>;

  readonly getPullRequestDetail: (input: {
    readonly cwd: string;
    readonly repository: string;
    readonly number: number;
  }) => Effect.Effect<GitHubPullRequestDetailData, GitHubCliError>;

  readonly getPullRequestStack: (input: {
    readonly cwd: string;
    readonly repository: string;
    readonly number: number;
  }) => Effect.Effect<PullRequestStack | null, GitHubCliError>;

  readonly getRepositoryMergeCapabilities: (input: {
    readonly cwd: string;
    readonly repository: string;
  }) => Effect.Effect<PullRequestMergeCapabilities, GitHubCliError>;

  readonly getPullRequestDiff: (input: {
    readonly cwd: string;
    readonly repository: string;
    readonly number: number;
  }) => Effect.Effect<{ readonly patch: string; readonly truncated: boolean }, GitHubCliError>;

  readonly runPullRequestAction: (input: {
    readonly cwd: string;
    readonly repository: string;
    readonly number: number;
    readonly action: "merge" | "ready" | "draft" | "close" | "reopen" | "approve";
    readonly mergeMethod?: PullRequestMergeMethod;
  }) => Effect.Effect<{ readonly mergeOutcome: "merged" | "enqueued" | null }, GitHubCliError>;

  readonly updatePullRequestBranch: (input: {
    readonly cwd: string;
    readonly repository: string;
    readonly number: number;
  }) => Effect.Effect<void, GitHubCliError>;

  readonly commentOnPullRequest: (input: {
    readonly cwd: string;
    readonly repository: string;
    readonly number: number;
    readonly body: string;
  }) => Effect.Effect<void, GitHubCliError>;

  readonly editPullRequestTitle: (input: {
    readonly cwd: string;
    readonly repository: string;
    readonly number: number;
    readonly title: string;
  }) => Effect.Effect<void, GitHubCliError>;

  readonly listOpenPullRequests: (input: {
    readonly cwd: string;
    readonly headSelector: string;
    readonly limit?: number;
  }) => Effect.Effect<ReadonlyArray<GitHubPullRequestSummary>, GitHubCliError>;

  readonly listPullRequests: (input: {
    readonly cwd: string;
    readonly headSelector: string;
    readonly limit?: number;
  }) => Effect.Effect<ReadonlyArray<GitHubPullRequestSummary>, GitHubCliError>;

  readonly getPullRequest: (input: {
    readonly cwd: string;
    readonly reference: string;
    readonly background?: boolean;
  }) => Effect.Effect<GitHubPullRequestSummary, GitHubCliError>;

  readonly getPullRequestWithChecks: (input: {
    readonly cwd: string;
    readonly reference: string;
  }) => Effect.Effect<
    {
      readonly summary: GitHubPullRequestSummary;
      readonly checks: ReadonlyArray<GitPullRequestCheck>;
      readonly headSha: string | null;
    },
    GitHubCliError
  >;

  readonly getPullRequestReviewComments: (input: {
    readonly cwd: string;
    readonly host: string;
    readonly owner: string;
    readonly repo: string;
    readonly number: number;
  }) => Effect.Effect<GitHubPullRequestReviewCommentsResult, GitHubCliError>;

  readonly getRepositoryCloneUrls: (input: {
    readonly cwd: string;
    readonly repository: string;
  }) => Effect.Effect<GitHubRepositoryCloneUrls, GitHubCliError>;

  readonly createPullRequest: (input: {
    readonly cwd: string;
    readonly baseBranch: string;
    readonly headSelector: string;
    readonly title: string;
    readonly bodyFile: string;
    readonly draft?: boolean;
  }) => Effect.Effect<void, GitHubCliError>;

  readonly getDefaultBranch: (input: {
    readonly cwd: string;
  }) => Effect.Effect<string | null, GitHubCliError>;

  readonly checkoutPullRequest: (input: {
    readonly cwd: string;
    readonly reference: string;
    readonly force?: boolean;
  }) => Effect.Effect<void, GitHubCliError>;
}

export class GitHubCli extends ServiceMap.Service<GitHubCli, GitHubCliShape>()(
  "synara/git/Services/GitHubCli",
) {}
