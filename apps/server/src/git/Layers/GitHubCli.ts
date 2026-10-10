import { Effect, Layer, Option, Schema } from "effect";
import {
  PositiveInt,
  TrimmedNonEmptyString,
  type GitHubInboxSort,
  type GitHubIssueState,
  type GitHubIssueStateReason,
  WorkItemAttachment,
  type GitPullRequestCheck,
  type GitPullRequestCheckStatus,
  type GitPullRequestComment,
  type PullRequestActor,
  type PullRequestCheck,
  type PullRequestComment,
  type PullRequestCommit,
  type PullRequestCommitAuthor,
  type PullRequestLabel,
  type PullRequestMergeCapabilities,
  type PullRequestStack,
  type PullRequestStackSummary,
} from "@synara/contracts";
import { githubAvatarUrlForLogin } from "@synara/shared/githubAvatar";
import {
  isValidGitHubRepositoryNameWithOwner,
  parseGitHubRepositoryNameWithOwnerFromRemoteUrl,
} from "@synara/shared/githubRepository";

import { runProcess } from "../../processRunner";
import { makeKeyedSingleFlightCache } from "../../pullRequests/KeyedSingleFlightCache";
import { GitHubCliError } from "../Errors.ts";
import { makeGitHubReadGate } from "../githubReadGate.ts";
import {
  GitHubCli,
  PULL_REQUEST_SUMMARY_JSON_FIELDS,
  type GitHubRepositoryCloneUrls,
  type GitHubCliShape,
  type GitHubPullRequestDetailData,
  type GitHubGraphQlRateLimit,
  type GitHubInboxIssue,
  type GitHubInboxPullRequest,
  type GitHubInboxRemoteItem,
  type GitHubIssueDetailData,
  type GitHubPullRequestListItem,
  type GitHubPullRequestSummary,
  type GitHubRepositoryChangeProbe,
  type GitHubRepositoryInboxInvolvement,
  type GitHubRepositoryInboxLists,
  type GitHubRepositoryInboxLookup,
} from "../Services/GitHubCli.ts";

const DEFAULT_TIMEOUT_MS = 30_000;
const PULL_REQUEST_DIFF_MAX_BYTES = 8 * 1024 * 1024;
const GITHUB_HOST = "github.com";

export const PULL_REQUEST_DETAIL_JSON_FIELDS =
  "number,title,body,url,author,state,isDraft,mergeable,mergeStateStatus,additions,deletions,changedFiles,headRefName,baseRefName,reviewDecision,reviewRequests,reviews,comments,statusCheckRollup,commits,labels,maintainerCanModify,createdAt,updatedAt,mergedAt,closedAt";

/**
 * GitHub's primary ("API rate limit exceeded"), secondary ("secondary rate limit"), and abuse
 * (HTTP 429) limits. Matched on phrases rather than the bare word so a command line echoed into
 * the message, such as a GraphQL document selecting `rateLimit`, cannot trigger it.
 */
export function isGitHubRateLimitMessage(message: string): boolean {
  const lower = message.toLowerCase();
  return (
    lower.includes("api rate limit") ||
    lower.includes("secondary rate limit") ||
    lower.includes("rate limit exceeded") ||
    lower.includes("rate limit already exceeded") ||
    lower.includes("http 429") ||
    (lower.includes("http 403") && lower.includes("rate limit"))
  );
}

function normalizeGitHubCliError(operation: "execute" | "stdout", error: unknown): GitHubCliError {
  if (error instanceof Error) {
    if (error.message.includes("Command not found: gh")) {
      return new GitHubCliError({
        operation,
        detail: "GitHub CLI (`gh`) is required but not available on PATH.",
        reason: "not-installed",
        cause: error,
      });
    }

    const lower = error.message.toLowerCase();
    if (
      lower.includes("authentication failed") ||
      lower.includes("not logged in") ||
      lower.includes("gh auth login") ||
      lower.includes("no oauth token") ||
      lower.includes("bad credentials") ||
      lower.includes("http 401") ||
      lower.includes("401 unauthorized")
    ) {
      return new GitHubCliError({
        operation,
        detail: "GitHub CLI is not authenticated. Run `gh auth login` and retry.",
        reason: "not-authenticated",
        cause: error,
      });
    }

    if (isGitHubRateLimitMessage(error.message)) {
      return new GitHubCliError({
        operation,
        detail: "GitHub rate limit reached. Synara will retry after the limit resets.",
        reason: "rate-limited",
        cause: error,
      });
    }

    if (
      lower.includes("could not resolve to a pullrequest") ||
      lower.includes("repository.pullrequest") ||
      lower.includes("no pull requests found for branch") ||
      lower.includes("pull request not found")
    ) {
      return new GitHubCliError({
        operation,
        detail: "Pull request not found. Check the PR number or URL and try again.",
        reason: "other",
        cause: error,
      });
    }

    return new GitHubCliError({
      operation,
      detail: `GitHub CLI command failed: ${error.message}`,
      reason: "other",
      cause: error,
    });
  }

  return new GitHubCliError({
    operation,
    detail: "GitHub CLI command failed.",
    reason: "other",
    cause: error,
  });
}

// GitHub reports MERGEABLE/CONFLICTING/UNKNOWN; UNKNOWN also stands in for the
// transient window right after a push while GitHub recomputes mergeability.
function normalizePullRequestMergeability(
  mergeable: string | null | undefined,
): "mergeable" | "conflicting" | "unknown" {
  switch (mergeable) {
    case "MERGEABLE":
      return "mergeable";
    case "CONFLICTING":
      return "conflicting";
    default:
      return "unknown";
  }
}

function normalizeDiffCount(value: number | null | undefined): number | null {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : null;
}

function normalizePullRequestState(input: {
  state?: string | null | undefined;
  mergedAt?: string | null | undefined;
}): "open" | "closed" | "merged" {
  const mergedAt = input.mergedAt;
  const state = input.state;
  if ((typeof mergedAt === "string" && mergedAt.trim().length > 0) || state === "MERGED") {
    return "merged";
  }
  if (state === "CLOSED") {
    return "closed";
  }
  return "open";
}

const RawGitHubPullRequestSchema = Schema.Struct({
  number: PositiveInt,
  title: TrimmedNonEmptyString,
  url: TrimmedNonEmptyString,
  baseRefName: TrimmedNonEmptyString,
  headRefName: TrimmedNonEmptyString,
  state: Schema.optional(Schema.NullOr(Schema.String)),
  mergedAt: Schema.optional(Schema.NullOr(Schema.String)),
  isDraft: Schema.optional(Schema.NullOr(Schema.Boolean)),
  mergeable: Schema.optional(Schema.NullOr(Schema.String)),
  additions: Schema.optional(Schema.NullOr(Schema.Number)),
  deletions: Schema.optional(Schema.NullOr(Schema.Number)),
  changedFiles: Schema.optional(Schema.NullOr(Schema.Number)),
  isCrossRepository: Schema.optional(Schema.Boolean),
  headRepository: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        nameWithOwner: Schema.String,
      }),
    ),
  ),
  headRepositoryOwner: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        login: Schema.String,
      }),
    ),
  ),
  updatedAt: Schema.optional(Schema.NullOr(Schema.String)),
});

const RawGitHubRepositoryCloneUrlsSchema = Schema.Struct({
  nameWithOwner: TrimmedNonEmptyString,
  url: TrimmedNonEmptyString,
  sshUrl: TrimmedNonEmptyString,
});

// `gh pr view --json statusCheckRollup` mixes CheckRun and StatusContext nodes; both are
// covered by one permissive shape and told apart by which fields are populated.
const RawStatusCheckRollupItemSchema = Schema.Struct({
  name: Schema.optional(Schema.NullOr(Schema.String)),
  context: Schema.optional(Schema.NullOr(Schema.String)),
  status: Schema.optional(Schema.NullOr(Schema.String)),
  conclusion: Schema.optional(Schema.NullOr(Schema.String)),
  state: Schema.optional(Schema.NullOr(Schema.String)),
  detailsUrl: Schema.optional(Schema.NullOr(Schema.String)),
  targetUrl: Schema.optional(Schema.NullOr(Schema.String)),
  description: Schema.optional(Schema.NullOr(Schema.String)),
  startedAt: Schema.optional(Schema.NullOr(Schema.String)),
  completedAt: Schema.optional(Schema.NullOr(Schema.String)),
});

const RawPullRequestChecksSchema = Schema.Struct({
  statusCheckRollup: Schema.optional(Schema.NullOr(Schema.Array(RawStatusCheckRollupItemSchema))),
});

const RawActorSchema = Schema.Struct({
  __typename: Schema.optional(Schema.NullOr(Schema.String)),
  login: Schema.optional(TrimmedNonEmptyString),
  slug: Schema.optional(TrimmedNonEmptyString),
  name: Schema.optional(Schema.NullOr(Schema.String)),
  avatarUrl: Schema.optional(Schema.NullOr(Schema.String)),
  url: Schema.optional(Schema.NullOr(Schema.String)),
});

// Commit authors are the one GitHub actor shape that may be anonymous. `gh`
// emits empty or null logins for commits authored with a local git identity;
// keep that exception local to commits so PR users, reviewers, and comments
// continue to reject malformed actor payloads.
const RawCommitAuthorSchema = Schema.Struct({
  login: Schema.optional(Schema.NullOr(Schema.String)),
  name: Schema.optional(Schema.NullOr(Schema.String)),
  avatarUrl: Schema.optional(Schema.NullOr(Schema.String)),
  url: Schema.optional(Schema.NullOr(Schema.String)),
});

const RawLabelSchema = Schema.Struct({
  name: TrimmedNonEmptyString,
  color: Schema.optional(Schema.NullOr(Schema.String)),
});

const RawReviewSchema = Schema.Struct({
  id: Schema.optional(Schema.NullOr(Schema.String)),
  body: Schema.optional(Schema.NullOr(Schema.String)),
  state: Schema.optional(Schema.NullOr(Schema.String)),
  submittedAt: Schema.optional(Schema.NullOr(Schema.String)),
  updatedAt: Schema.optional(Schema.NullOr(Schema.String)),
  url: Schema.optional(Schema.NullOr(Schema.String)),
  author: Schema.optional(Schema.NullOr(RawActorSchema)),
});

const RawIssueCommentSchema = Schema.Struct({
  id: Schema.optional(Schema.NullOr(Schema.String)),
  body: Schema.optional(Schema.NullOr(Schema.String)),
  createdAt: Schema.optional(Schema.NullOr(Schema.String)),
  updatedAt: Schema.optional(Schema.NullOr(Schema.String)),
  url: Schema.optional(Schema.NullOr(Schema.String)),
  author: Schema.optional(Schema.NullOr(RawActorSchema)),
});

const RawCommitSchema = Schema.Struct({
  oid: TrimmedNonEmptyString,
  messageHeadline: Schema.optional(Schema.NullOr(Schema.String)),
  messageBody: Schema.optional(Schema.NullOr(Schema.String)),
  committedDate: TrimmedNonEmptyString,
  authors: Schema.optional(Schema.NullOr(Schema.Array(RawCommitAuthorSchema))),
});

const RawRepositoryMergeCapabilitiesSchema = Schema.Struct({
  mergeCommitAllowed: Schema.Boolean,
  squashMergeAllowed: Schema.Boolean,
  rebaseMergeAllowed: Schema.Boolean,
  deleteBranchOnMerge: Schema.Boolean,
});

const RawPullRequestListItemSchema = Schema.Struct({
  number: PositiveInt,
  title: TrimmedNonEmptyString,
  url: TrimmedNonEmptyString,
  author: Schema.optional(Schema.NullOr(RawActorSchema)),
  headRefName: TrimmedNonEmptyString,
  baseRefName: TrimmedNonEmptyString,
  state: Schema.optional(Schema.NullOr(Schema.String)),
  mergedAt: Schema.optional(Schema.NullOr(Schema.String)),
  isDraft: Schema.optional(Schema.NullOr(Schema.Boolean)),
  additions: Schema.optional(Schema.NullOr(Schema.Number)),
  deletions: Schema.optional(Schema.NullOr(Schema.Number)),
  createdAt: TrimmedNonEmptyString,
  updatedAt: TrimmedNonEmptyString,
  reviewDecision: Schema.optional(Schema.NullOr(Schema.String)),
  reviewRequests: Schema.optional(Schema.NullOr(Schema.Array(RawActorSchema))),
  reviews: Schema.optional(Schema.NullOr(Schema.Array(RawReviewSchema))),
  labels: Schema.optional(Schema.NullOr(Schema.Array(RawLabelSchema))),
  mergeable: Schema.optional(Schema.NullOr(Schema.String)),
});

const RawPullRequestDetailSchema = Schema.Struct({
  ...RawPullRequestListItemSchema.fields,
  body: Schema.optional(Schema.NullOr(Schema.String)),
  mergeable: Schema.optional(Schema.NullOr(Schema.String)),
  mergeStateStatus: Schema.optional(Schema.NullOr(Schema.String)),
  changedFiles: Schema.optional(Schema.NullOr(Schema.Number)),
  comments: Schema.optional(Schema.NullOr(Schema.Array(RawIssueCommentSchema))),
  statusCheckRollup: Schema.optional(Schema.NullOr(Schema.Array(RawStatusCheckRollupItemSchema))),
  commits: Schema.optional(Schema.NullOr(Schema.Array(RawCommitSchema))),
  maintainerCanModify: Schema.optional(Schema.NullOr(Schema.Boolean)),
  closedAt: Schema.optional(Schema.NullOr(Schema.String)),
});

const RawGitHubPullRequestWithChecksSchema = Schema.Struct({
  ...RawGitHubPullRequestSchema.fields,
  ...RawPullRequestChecksSchema.fields,
  headRefOid: Schema.optional(Schema.NullOr(Schema.String)),
});

const PULL_REQUEST_REVIEW_THREAD_PAGE_SIZE = 50;
const PULL_REQUEST_REVIEW_THREAD_PAGE_LIMIT = 5;
const PULL_REQUEST_REVIEW_COMMENT_LIMIT = 20;
const PULL_REQUEST_STACK_ENTRY_LIMIT = 100;
const PULL_REQUEST_ASYNC_MERGE_POLL_LIMIT = 300;

// GraphQL review-threads query: resolved threads are filtered after fetch because GitHub's
// reviewThreads connection does not expose an unresolved-only argument.
const PULL_REQUEST_REVIEW_THREADS_QUERY = `query($owner: String!, $repo: String!, $number: Int!, $first: Int!, $after: String) {
  repository(owner: $owner, name: $repo) {
    pullRequest(number: $number) {
      reviewThreads(first: $first, after: $after) {
        nodes {
          isResolved
          comments(first: 1) {
            nodes {
              id
              body
              path
              url
              createdAt
              author { login }
            }
          }
        }
        pageInfo {
          hasNextPage
          endCursor
        }
      }
    }
  }
}`;

const PULL_REQUEST_STACK_QUERY = `query($owner: String!, $repo: String!, $number: Int!, $first: Int!, $after: String) {
  repository(owner: $owner, name: $repo) {
    pullRequest(number: $number) {
      stackEntry { position }
      stack {
        number
        size
        baseRefName
        entries(first: $first, after: $after) {
          totalCount
          nodes {
            position
            pullRequest {
              number
              title
              url
              headRefName
              baseRefName
              state
              isDraft
              mergedAt
              mergeable
              mergeStateStatus
            }
          }
          pageInfo {
            hasNextPage
            endCursor
          }
        }
      }
    }
  }
}`;

const RawGraphQlErrorSchema = Schema.Struct({
  message: Schema.optional(Schema.NullOr(Schema.String)),
});

const RawReviewThreadCommentSchema = Schema.Struct({
  id: TrimmedNonEmptyString,
  body: Schema.optional(Schema.NullOr(Schema.String)),
  path: Schema.optional(Schema.NullOr(Schema.String)),
  url: Schema.optional(Schema.NullOr(Schema.String)),
  createdAt: Schema.optional(Schema.NullOr(Schema.String)),
  author: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        login: Schema.optional(Schema.NullOr(Schema.String)),
      }),
    ),
  ),
});

const RawReviewThreadSchema = Schema.Struct({
  isResolved: Schema.optional(Schema.NullOr(Schema.Boolean)),
  comments: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        nodes: Schema.optional(
          Schema.NullOr(Schema.Array(Schema.NullOr(RawReviewThreadCommentSchema))),
        ),
      }),
    ),
  ),
});

const RawReviewThreadsResponseSchema = Schema.Struct({
  errors: Schema.optional(Schema.NullOr(Schema.Array(Schema.NullOr(RawGraphQlErrorSchema)))),
  data: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        repository: Schema.optional(
          Schema.NullOr(
            Schema.Struct({
              pullRequest: Schema.optional(
                Schema.NullOr(
                  Schema.Struct({
                    reviewThreads: Schema.optional(
                      Schema.NullOr(
                        Schema.Struct({
                          nodes: Schema.optional(
                            Schema.NullOr(Schema.Array(Schema.NullOr(RawReviewThreadSchema))),
                          ),
                          pageInfo: Schema.optional(
                            Schema.NullOr(
                              Schema.Struct({
                                hasNextPage: Schema.optional(Schema.NullOr(Schema.Boolean)),
                                endCursor: Schema.optional(Schema.NullOr(Schema.String)),
                              }),
                            ),
                          ),
                        }),
                      ),
                    ),
                  }),
                ),
              ),
            }),
          ),
        ),
      }),
    ),
  ),
});

const RawPullRequestStackEntrySchema = Schema.Struct({
  position: PositiveInt,
  pullRequest: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        number: PositiveInt,
        title: TrimmedNonEmptyString,
        url: TrimmedNonEmptyString,
        headRefName: TrimmedNonEmptyString,
        baseRefName: TrimmedNonEmptyString,
        state: Schema.optional(Schema.NullOr(Schema.String)),
        isDraft: Schema.optional(Schema.NullOr(Schema.Boolean)),
        mergedAt: Schema.optional(Schema.NullOr(Schema.String)),
        mergeable: Schema.optional(Schema.NullOr(Schema.String)),
        mergeStateStatus: Schema.optional(Schema.NullOr(Schema.String)),
      }),
    ),
  ),
});

const RawPullRequestStackResponseSchema = Schema.Struct({
  errors: Schema.optional(Schema.NullOr(Schema.Array(Schema.NullOr(RawGraphQlErrorSchema)))),
  data: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        repository: Schema.optional(
          Schema.NullOr(
            Schema.Struct({
              pullRequest: Schema.optional(
                Schema.NullOr(
                  Schema.Struct({
                    stackEntry: Schema.optional(
                      Schema.NullOr(Schema.Struct({ position: PositiveInt })),
                    ),
                    stack: Schema.optional(
                      Schema.NullOr(
                        Schema.Struct({
                          number: PositiveInt,
                          size: PositiveInt,
                          baseRefName: TrimmedNonEmptyString,
                          entries: Schema.Struct({
                            totalCount: PositiveInt,
                            nodes: Schema.optional(
                              Schema.NullOr(
                                Schema.Array(Schema.NullOr(RawPullRequestStackEntrySchema)),
                              ),
                            ),
                            pageInfo: Schema.optional(
                              Schema.NullOr(
                                Schema.Struct({
                                  hasNextPage: Schema.optional(Schema.NullOr(Schema.Boolean)),
                                  endCursor: Schema.optional(Schema.NullOr(Schema.String)),
                                }),
                              ),
                            ),
                          }),
                        }),
                      ),
                    ),
                  }),
                ),
              ),
            }),
          ),
        ),
      }),
    ),
  ),
});

type RawPullRequestStackEntry = Schema.Schema.Type<typeof RawPullRequestStackEntrySchema>;
type RawPullRequestStackResponse = Schema.Schema.Type<typeof RawPullRequestStackResponseSchema>;

const RawAsyncMergeResultSchema = Schema.Struct({
  status: Schema.Literals(["pending", "merged", "enqueued", "failed"]),
  details: Schema.Struct({
    message: Schema.optional(Schema.NullOr(Schema.String)),
    uuid: Schema.optional(Schema.NullOr(Schema.String)),
  }),
});

function normalizePullRequestSummary(
  raw: Schema.Schema.Type<typeof RawGitHubPullRequestSchema>,
): GitHubPullRequestSummary {
  const headRepositoryNameWithOwner = raw.headRepository?.nameWithOwner ?? null;
  const headRepositoryOwnerLogin =
    raw.headRepositoryOwner?.login ??
    (typeof headRepositoryNameWithOwner === "string" && headRepositoryNameWithOwner.includes("/")
      ? (headRepositoryNameWithOwner.split("/")[0] ?? null)
      : null);
  return {
    number: raw.number,
    title: raw.title,
    url: raw.url,
    baseRefName: raw.baseRefName,
    headRefName: raw.headRefName,
    state: normalizePullRequestState(raw),
    isDraft: raw.isDraft === true,
    mergeability: normalizePullRequestMergeability(raw.mergeable),
    additions: normalizeDiffCount(raw.additions),
    deletions: normalizeDiffCount(raw.deletions),
    changedFiles: normalizeDiffCount(raw.changedFiles),
    updatedAt: raw.updatedAt?.trim() || null,
    ...(typeof raw.isCrossRepository === "boolean"
      ? { isCrossRepository: raw.isCrossRepository }
      : {}),
    ...(headRepositoryNameWithOwner ? { headRepositoryNameWithOwner } : {}),
    ...(headRepositoryOwnerLogin ? { headRepositoryOwnerLogin } : {}),
  };
}

// Maps StatusContext states and CheckRun statuses/conclusions onto the shared check status.
function normalizeCheckStatus(
  item: Schema.Schema.Type<typeof RawStatusCheckRollupItemSchema>,
): GitPullRequestCheckStatus {
  if (typeof item.state === "string" && item.state.length > 0) {
    switch (item.state) {
      case "SUCCESS":
        return "success";
      case "FAILURE":
      case "ERROR":
        return "failure";
      default:
        return "pending";
    }
  }

  if (typeof item.status === "string" && item.status !== "COMPLETED") {
    return "pending";
  }

  switch (item.conclusion) {
    case "SUCCESS":
      return "success";
    case "FAILURE":
    case "TIMED_OUT":
    case "ACTION_REQUIRED":
    case "STARTUP_FAILURE":
      return "failure";
    case "SKIPPED":
      return "skipped";
    case "CANCELLED":
      return "cancelled";
    case "NEUTRAL":
    case "STALE":
      return "neutral";
    default:
      return "pending";
  }
}

function normalizePullRequestChecks(
  raw: Schema.Schema.Type<typeof RawPullRequestChecksSchema>,
): GitPullRequestCheck[] {
  const checks: GitPullRequestCheck[] = [];
  for (const item of raw.statusCheckRollup ?? []) {
    const name = (item.name ?? item.context ?? "").trim();
    if (name.length === 0) {
      continue;
    }
    checks.push({
      name,
      status: normalizeCheckStatus(item),
      url: item.detailsUrl ?? item.targetUrl ?? null,
    });
  }
  return checks;
}

function normalizeActor(
  raw: Schema.Schema.Type<typeof RawActorSchema> | null | undefined,
): PullRequestActor | null {
  if (!raw) return null;
  const login = raw.login?.trim() || raw.slug?.trim() || null;
  if (!login) return null;
  const rawLogin = raw.login?.trim() || null;
  return {
    login,
    name: raw.name?.trim() || null,
    // gh's JSON never includes avatar URLs, so derive the canonical login-addressed one —
    // but only from a real user login. A team's slug is not a username, and deriving from it
    // could show an unrelated user who happens to share the name.
    avatarUrl: raw.avatarUrl?.trim() || (rawLogin ? githubAvatarUrlForLogin(rawLogin) : null),
    url: raw.url?.trim() || null,
  };
}

function normalizeCommitAuthor(
  raw: Schema.Schema.Type<typeof RawCommitAuthorSchema>,
): PullRequestCommitAuthor | null {
  const login = raw.login?.trim() || null;
  const name = raw.name?.trim() || null;
  if (!login && !name) return null;
  return {
    login,
    name,
    avatarUrl: login ? raw.avatarUrl?.trim() || githubAvatarUrlForLogin(login) : null,
    url: login
      ? raw.url?.trim() ||
        (login.startsWith("app/") ? null : `https://github.com/${encodeURIComponent(login)}`)
      : null,
  };
}

function normalizeLabels(
  raw: ReadonlyArray<Schema.Schema.Type<typeof RawLabelSchema>> | null | undefined,
): PullRequestLabel[] {
  return (raw ?? []).map((label) => ({ name: label.name, color: label.color?.trim() || null }));
}

function nonNegativeCount(value: number | null | undefined): number {
  return normalizeDiffCount(value) ?? 0;
}

function normalizePullRequestListItem(
  raw: Schema.Schema.Type<typeof RawPullRequestListItemSchema>,
): GitHubPullRequestListItem {
  return {
    number: raw.number,
    title: raw.title,
    url: raw.url,
    author: normalizeActor(raw.author),
    headBranch: raw.headRefName,
    baseBranch: raw.baseRefName,
    state: normalizePullRequestState(raw),
    isDraft: raw.isDraft === true,
    additions: nonNegativeCount(raw.additions),
    deletions: nonNegativeCount(raw.deletions),
    createdAt: raw.createdAt,
    updatedAt: raw.updatedAt,
    reviewDecision: raw.reviewDecision?.trim() || null,
    // Only User review requests have a login. A Team slug is not a viewer identity and
    // comparing it with the current user's login would create false-positive badges.
    reviewRequestLogins: (raw.reviewRequests ?? []).flatMap((actor) => {
      if (actor.__typename === "Team") return [];
      const login = actor.login?.trim() || null;
      return login ? [login] : [];
    }),
    labels: normalizeLabels(raw.labels),
    mergeability: normalizePullRequestMergeability(raw.mergeable),
    stack: null,
  };
}

function normalizeDetailedChecks(
  raw: Schema.Schema.Type<typeof RawPullRequestChecksSchema>,
): PullRequestCheck[] {
  return (raw.statusCheckRollup ?? []).flatMap((item) => {
    const name = (item.name ?? item.context ?? "").trim();
    if (!name) return [];
    return [
      {
        name,
        status: normalizeCheckStatus(item),
        description: item.description?.trim() || null,
        url: item.detailsUrl ?? item.targetUrl ?? null,
        startedAt: item.startedAt?.trim() || null,
        completedAt: item.completedAt?.trim() || null,
      },
    ];
  });
}

function normalizeDetailComments(
  raw: Pick<Schema.Schema.Type<typeof RawPullRequestDetailSchema>, "comments" | "reviews">,
): PullRequestComment[] {
  const issueComments: PullRequestComment[] = (raw.comments ?? []).flatMap((comment, index) => {
    if (!comment.createdAt) return [];
    return [
      {
        id: comment.id?.trim() || `issue-comment-${index}-${comment.createdAt}`,
        kind: "issue-comment" as const,
        author: normalizeActor(comment.author),
        body: comment.body ?? "",
        createdAt: comment.createdAt,
        updatedAt: comment.updatedAt?.trim() || null,
        url: comment.url?.trim() || null,
        path: null,
        reviewState: null,
      },
    ];
  });
  const reviews: PullRequestComment[] = (raw.reviews ?? []).flatMap((review, index) => {
    const createdAt = review.submittedAt?.trim() || review.updatedAt?.trim();
    if (!createdAt) return [];
    return [
      {
        id: review.id?.trim() || `review-${index}-${createdAt}`,
        kind: "review" as const,
        author: normalizeActor(review.author),
        body: review.body ?? "",
        createdAt,
        updatedAt: review.updatedAt?.trim() || null,
        url: review.url?.trim() || null,
        path: null,
        reviewState: review.state?.trim() || null,
      },
    ];
  });
  return [...issueComments, ...reviews];
}

function normalizePullRequestDetail(
  raw: Schema.Schema.Type<typeof RawPullRequestDetailSchema>,
): GitHubPullRequestDetailData {
  const reviewers = new Map<string, PullRequestActor>();
  for (const actor of [
    ...(raw.reviewRequests ?? []),
    ...(raw.reviews ?? []).flatMap((review) => (review.author ? [review.author] : [])),
  ]) {
    const normalized = normalizeActor(actor);
    if (normalized) reviewers.set(normalized.login.toLowerCase(), normalized);
  }
  return {
    ...normalizePullRequestListItem(raw),
    body: raw.body ?? "",
    mergeable: raw.mergeable?.trim() || null,
    mergeStateStatus: raw.mergeStateStatus?.trim() || null,
    changedFiles: nonNegativeCount(raw.changedFiles),
    mergedAt: raw.mergedAt?.trim() || null,
    closedAt: raw.closedAt?.trim() || null,
    maintainerCanModify: raw.maintainerCanModify === true,
    reviewers: [...reviewers.values()],
    checks: normalizeDetailedChecks(raw),
    comments: normalizeDetailComments(raw),
    commits: (raw.commits ?? []).map(
      (commit): PullRequestCommit => ({
        oid: commit.oid,
        messageHeadline: commit.messageHeadline?.trim() ?? "",
        messageBody: commit.messageBody ?? "",
        committedDate: commit.committedDate,
        authors: (commit.authors ?? []).flatMap((actor) => {
          const normalized = normalizeCommitAuthor(actor);
          return normalized ? [normalized] : [];
        }),
      }),
    ),
  };
}

function normalizePullRequestReviewComments(
  raw: Schema.Schema.Type<typeof RawReviewThreadsResponseSchema>,
): GitPullRequestComment[] {
  const threads = raw.data?.repository?.pullRequest?.reviewThreads?.nodes ?? [];
  const comments: GitPullRequestComment[] = [];
  for (const thread of threads) {
    if (!thread || thread.isResolved === true) {
      continue;
    }
    const rootComment = thread.comments?.nodes?.find((node) => node !== null) ?? null;
    if (!rootComment) {
      continue;
    }
    comments.push({
      id: rootComment.id,
      author: rootComment.author?.login?.trim() || null,
      body: rootComment.body ?? "",
      path: rootComment.path?.trim() || null,
      url: rootComment.url ?? null,
      createdAt: rootComment.createdAt?.trim() || null,
    });
  }
  return comments;
}

function getGraphQlErrorDetail(raw: {
  readonly errors?:
    | ReadonlyArray<{ readonly message?: string | null | undefined } | null>
    | null
    | undefined;
}): string | null {
  const messages =
    raw.errors
      ?.flatMap((error) => {
        const message = error?.message?.trim();
        return message ? [message] : [];
      })
      .join("; ") ?? "";
  return messages.length > 0 ? `GitHub GraphQL returned errors: ${messages}` : null;
}

function getPullRequestReviewThreadsPageInfo(
  raw: Schema.Schema.Type<typeof RawReviewThreadsResponseSchema>,
): { hasNextPage: boolean; endCursor: string | null } {
  const pageInfo = raw.data?.repository?.pullRequest?.reviewThreads?.pageInfo;
  return {
    hasNextPage: pageInfo?.hasNextPage === true,
    endCursor: pageInfo?.endCursor?.trim() || null,
  };
}

function normalizePullRequestStack(
  raw: RawPullRequestStackResponse,
  selectedPullRequestNumber: number,
  rawEntries = raw.data?.repository?.pullRequest?.stack?.entries.nodes ?? [],
): Effect.Effect<PullRequestStack | null, GitHubCliError> {
  const graphQlErrorDetail = getGraphQlErrorDetail(raw);
  if (graphQlErrorDetail) {
    return Effect.fail(
      new GitHubCliError({
        operation: "getPullRequestStack",
        detail: graphQlErrorDetail,
        reason: "other",
      }),
    );
  }

  const pullRequest = raw.data?.repository?.pullRequest;
  const stack = pullRequest?.stack;
  const selectedEntry = pullRequest?.stackEntry;
  if (!stack && !selectedEntry) return Effect.succeed(null);
  if (!stack || !selectedEntry) {
    return Effect.fail(
      new GitHubCliError({
        operation: "getPullRequestStack",
        detail: "GitHub returned incomplete pull request stack metadata.",
        reason: "other",
      }),
    );
  }

  const entries = rawEntries
    .flatMap((entry) => {
      const member = entry?.pullRequest;
      if (!entry || !member) return [];
      return [
        {
          position: entry.position,
          number: member.number,
          title: member.title,
          url: member.url,
          headBranch: member.headRefName,
          baseBranch: member.baseRefName,
          state: normalizePullRequestState(member),
          isDraft: member.isDraft === true,
          mergeability: normalizePullRequestMergeability(member.mergeable),
          mergeStateStatus: member.mergeStateStatus?.trim() || null,
        },
      ];
    })
    .toSorted((left, right) => left.position - right.position);

  if (
    stack.size !== stack.entries.totalCount ||
    entries.length !== stack.size ||
    selectedEntry.position > stack.size ||
    entries.some((entry, index) => entry.position !== index + 1) ||
    entries[selectedEntry.position - 1]?.number !== selectedPullRequestNumber
  ) {
    return Effect.fail(
      new GitHubCliError({
        operation: "getPullRequestStack",
        detail: "GitHub returned a partial or inconsistent pull request stack.",
        reason: "other",
      }),
    );
  }

  return Effect.succeed({
    number: stack.number,
    size: stack.size,
    position: selectedEntry.position,
    baseBranch: stack.baseRefName,
    entries,
  });
}

function getPullRequestStackPageInfo(raw: RawPullRequestStackResponse): {
  hasNextPage: boolean;
  endCursor: string | null;
} {
  const pageInfo = raw.data?.repository?.pullRequest?.stack?.entries.pageInfo;
  return {
    hasNextPage: pageInfo?.hasNextPage === true,
    endCursor: pageInfo?.endCursor?.trim() || null,
  };
}

// ---------------------------------------------------------------------------------------------
// GitHub inbox: two GraphQL documents per repository and state, sent at the same time: the
// repository lists, and the viewer's `involves:@me` search. Pinned items beyond the list cap use
// a separate by-number lookup.
// ---------------------------------------------------------------------------------------------

/** Per-repository page size for the pull request list, the issue list, and each search alias. */
export const GITHUB_INBOX_PAGE_SIZE = 50;

// Stack fields are a progressive enhancement. They are PR node fields, so they ride the same
// request; if GitHub ever rejects them, the layer retries once without them (see below).
function githubInboxFragments(options: { readonly includeStacks: boolean }): string {
  return `fragment InboxActorFields on Actor { __typename login avatarUrl url ... on User { name } }
fragment InboxPullRequestFields on PullRequest {
  __typename number title url state isDraft additions deletions createdAt updatedAt closedAt mergedAt
  headRefName baseRefName reviewDecision mergeable
  author { ...InboxActorFields }
  reviewRequests(first: 20) { nodes { requestedReviewer { __typename ... on User { login } ... on Team { slug } } } }
  labels(first: 20) { nodes { name color } }
  assignees(first: 10) { nodes { login avatarUrl url name } }
  comments { totalCount }${options.includeStacks ? "\n  stackEntry { position }\n  stack { number size baseRefName }" : ""}
}
fragment InboxIssueFields on Issue {
  __typename number title url state stateReason createdAt updatedAt closedAt
  author { ...InboxActorFields }
  labels(first: 20) { nodes { name color } }
  assignees(first: 10) { nodes { login avatarUrl url name } }
  comments { totalCount }
}`;
}

/**
 * Lists document for one repository, state, and sort: the first 50 pull requests and
 * issues with full row fields, the review-requested numbers and count, the viewer, and the
 * GraphQL budget. Sent together with {@link buildGitHubInboxInvolvementQuery}.
 */
export function buildGitHubInboxQuery(options: {
  readonly includeStacks: boolean;
  readonly sort?: GitHubInboxSort;
}): string {
  const orderField = options.sort === "created" ? "CREATED_AT" : "UPDATED_AT";
  return `query($owner: String!, $name: String!, $prStates: [PullRequestState!], $issueStates: [IssueState!], $reviewQuery: String!, $includeReview: Boolean!) {
  viewer { login }
  rateLimit { cost remaining resetAt }
  repository(owner: $owner, name: $name) {
    pullRequests(states: $prStates, first: ${GITHUB_INBOX_PAGE_SIZE}, orderBy: {field: ${orderField}, direction: DESC}) {
      totalCount nodes { ...InboxPullRequestFields }
    }
    issues(states: $issueStates, first: ${GITHUB_INBOX_PAGE_SIZE}, orderBy: {field: ${orderField}, direction: DESC}) {
      totalCount nodes { ...InboxIssueFields }
    }
  }
  reviewRequested: search(query: $reviewQuery, type: ISSUE, first: ${GITHUB_INBOX_PAGE_SIZE}) @include(if: $includeReview) {
    issueCount nodes { ... on PullRequest { number } }
  }
}
${githubInboxFragments(options)}`;
}

/**
 * Involvement document for one repository and state: the `involves:@me` search with full row
 * fields, so items older than the lists need no second request, and the GraphQL budget. A
 * separate document so it runs in parallel with {@link buildGitHubInboxQuery}.
 */
export function buildGitHubInboxInvolvementQuery(options: {
  readonly includeStacks: boolean;
}): string {
  return `query($mineQuery: String!) {
  rateLimit { cost remaining resetAt }
  mine: search(query: $mineQuery, type: ISSUE, first: ${GITHUB_INBOX_PAGE_SIZE}) {
    issueCount nodes { __typename ...InboxPullRequestFields ...InboxIssueFields }
  }
}
${githubInboxFragments(options)}`;
}

/** Read specific pull requests or issues by number with the same row fields as the lists. Used
 * for pinned items beyond the list cap. */
export function buildGitHubInboxItemsQuery(
  numbers: ReadonlyArray<number>,
  options: { readonly includeStacks: boolean },
): string {
  const selections = numbers
    .map(
      (number) =>
        `    item_${number}: issueOrPullRequest(number: ${number}) { __typename ...InboxPullRequestFields ...InboxIssueFields }`,
    )
    .join("\n");
  return `query($owner: String!, $name: String!) {
  rateLimit { cost remaining resetAt }
  repository(owner: $owner, name: $name) {
${selections}
  }
}
${githubInboxFragments(options)}`;
}

/** `gh api graphql` variables for {@link buildGitHubInboxInvolvementQuery}. The repository must
 * already be validated, since it is interpolated into GitHub search syntax. */
export function githubInboxInvolvementQueryVariables(
  repository: string,
  state: "open" | "closed",
  sort: GitHubInboxSort = "updated",
): string[] {
  return ["-f", `mineQuery=repo:${repository} is:${state} involves:@me sort:${sort}-desc`];
}

/** `gh api graphql` variables for {@link buildGitHubInboxQuery}. The repository must already be
 * validated, since it is interpolated into GitHub search syntax. */
export function githubInboxQueryVariables(repository: string, state: "open" | "closed"): string[] {
  const [owner = "", name = ""] = repository.split("/");
  const statesArgs =
    state === "open"
      ? ["-f", "prStates[]=OPEN", "-f", "issueStates[]=OPEN"]
      : ["-f", "prStates[]=CLOSED", "-f", "prStates[]=MERGED", "-f", "issueStates[]=CLOSED"];
  return [
    "-F",
    `owner=${owner}`,
    "-F",
    `name=${name}`,
    ...statesArgs,
    "-f",
    `reviewQuery=repo:${repository} is:pr is:open review-requested:@me`,
    // Closed and merged pull requests cannot have a pending review request.
    "-F",
    `includeReview=${state === "open" ? "true" : "false"}`,
  ];
}

const RawGraphQlCountSchema = Schema.Struct({
  totalCount: Schema.optional(Schema.NullOr(Schema.Number)),
});

const rawGraphQlNodes = <S extends Schema.Top>(node: S) =>
  Schema.Struct({
    nodes: Schema.optional(Schema.NullOr(Schema.Array(Schema.NullOr(node)))),
  });

const RawInboxPullRequestSchema = Schema.Struct({
  __typename: Schema.Literal("PullRequest"),
  number: PositiveInt,
  title: TrimmedNonEmptyString,
  url: TrimmedNonEmptyString,
  state: Schema.optional(Schema.NullOr(Schema.String)),
  isDraft: Schema.optional(Schema.NullOr(Schema.Boolean)),
  additions: Schema.optional(Schema.NullOr(Schema.Number)),
  deletions: Schema.optional(Schema.NullOr(Schema.Number)),
  createdAt: TrimmedNonEmptyString,
  updatedAt: TrimmedNonEmptyString,
  closedAt: Schema.optional(Schema.NullOr(Schema.String)),
  mergedAt: Schema.optional(Schema.NullOr(Schema.String)),
  headRefName: TrimmedNonEmptyString,
  baseRefName: TrimmedNonEmptyString,
  reviewDecision: Schema.optional(Schema.NullOr(Schema.String)),
  mergeable: Schema.optional(Schema.NullOr(Schema.String)),
  author: Schema.optional(Schema.NullOr(RawActorSchema)),
  reviewRequests: Schema.optional(
    Schema.NullOr(
      rawGraphQlNodes(
        Schema.Struct({ requestedReviewer: Schema.optional(Schema.NullOr(RawActorSchema)) }),
      ),
    ),
  ),
  labels: Schema.optional(Schema.NullOr(rawGraphQlNodes(RawLabelSchema))),
  assignees: Schema.optional(Schema.NullOr(rawGraphQlNodes(RawActorSchema))),
  comments: Schema.optional(Schema.NullOr(RawGraphQlCountSchema)),
  stackEntry: Schema.optional(Schema.NullOr(Schema.Struct({ position: PositiveInt }))),
  stack: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        number: PositiveInt,
        size: PositiveInt,
        baseRefName: TrimmedNonEmptyString,
      }),
    ),
  ),
});

const RawInboxIssueSchema = Schema.Struct({
  __typename: Schema.Literal("Issue"),
  number: PositiveInt,
  title: TrimmedNonEmptyString,
  url: TrimmedNonEmptyString,
  state: Schema.optional(Schema.NullOr(Schema.String)),
  stateReason: Schema.optional(Schema.NullOr(Schema.String)),
  createdAt: TrimmedNonEmptyString,
  updatedAt: TrimmedNonEmptyString,
  closedAt: Schema.optional(Schema.NullOr(Schema.String)),
  author: Schema.optional(Schema.NullOr(RawActorSchema)),
  labels: Schema.optional(Schema.NullOr(rawGraphQlNodes(RawLabelSchema))),
  assignees: Schema.optional(Schema.NullOr(rawGraphQlNodes(RawActorSchema))),
  comments: Schema.optional(Schema.NullOr(RawGraphQlCountSchema)),
});

const RawGraphQlRateLimitSchema = Schema.Struct({
  cost: Schema.optional(Schema.NullOr(Schema.Number)),
  remaining: Schema.optional(Schema.NullOr(Schema.Number)),
  resetAt: Schema.optional(Schema.NullOr(Schema.String)),
});

const RawGraphQlPathErrorSchema = Schema.Struct({
  type: Schema.optional(Schema.NullOr(Schema.String)),
  message: Schema.optional(Schema.NullOr(Schema.String)),
  path: Schema.optional(Schema.NullOr(Schema.Array(Schema.Union([Schema.String, Schema.Number])))),
});

const RawNodeList = Schema.optional(
  Schema.NullOr(
    Schema.Struct({
      totalCount: Schema.optional(Schema.NullOr(Schema.Number)),
      issueCount: Schema.optional(Schema.NullOr(Schema.Number)),
      nodes: Schema.optional(Schema.NullOr(Schema.Array(Schema.Unknown))),
    }),
  ),
);

const RawRepositoryInboxResponseSchema = Schema.Struct({
  errors: Schema.optional(Schema.NullOr(Schema.Array(Schema.NullOr(RawGraphQlPathErrorSchema)))),
  data: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        viewer: Schema.optional(Schema.NullOr(Schema.Struct({ login: TrimmedNonEmptyString }))),
        rateLimit: Schema.optional(Schema.NullOr(RawGraphQlRateLimitSchema)),
        repository: Schema.optional(
          Schema.NullOr(Schema.Struct({ pullRequests: RawNodeList, issues: RawNodeList })),
        ),
        reviewRequested: RawNodeList,
      }),
    ),
  ),
});

const RawRepositoryInvolvementResponseSchema = Schema.Struct({
  errors: Schema.optional(Schema.NullOr(Schema.Array(Schema.NullOr(RawGraphQlPathErrorSchema)))),
  data: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        rateLimit: Schema.optional(Schema.NullOr(RawGraphQlRateLimitSchema)),
        mine: RawNodeList,
      }),
    ),
  ),
});

const RawRepositoryInboxItemsResponseSchema = Schema.Struct({
  errors: Schema.optional(Schema.NullOr(Schema.Array(Schema.NullOr(RawGraphQlPathErrorSchema)))),
  data: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        rateLimit: Schema.optional(Schema.NullOr(RawGraphQlRateLimitSchema)),
        repository: Schema.optional(
          Schema.NullOr(Schema.Record(Schema.String, Schema.NullOr(Schema.Unknown))),
        ),
      }),
    ),
  ),
});

const decodeRawInboxPullRequest = Schema.decodeUnknownSync(RawInboxPullRequestSchema);
const decodeRawInboxIssue = Schema.decodeUnknownSync(RawInboxIssueSchema);

function graphQlNodes<T>(
  connection: { readonly nodes?: ReadonlyArray<T | null> | null | undefined } | null | undefined,
): T[] {
  return (connection?.nodes ?? []).filter((node): node is T => node !== null);
}

function normalizeInboxActors(
  connection:
    | {
        readonly nodes?:
          | ReadonlyArray<Schema.Schema.Type<typeof RawActorSchema> | null>
          | null
          | undefined;
      }
    | null
    | undefined,
): PullRequestActor[] {
  return graphQlNodes(connection).flatMap((actor) => {
    const normalized = normalizeActor(actor);
    return normalized ? [normalized] : [];
  });
}

function normalizeIssueState(state: string | null | undefined): GitHubIssueState {
  return state === "CLOSED" ? "closed" : "open";
}

function normalizeIssueStateReason(
  state: GitHubIssueState,
  reason: string | null | undefined,
): GitHubIssueStateReason | null {
  if (state !== "closed") return null;
  switch (reason?.trim().toUpperCase()) {
    case "COMPLETED":
      return "completed";
    case "NOT_PLANNED":
      return "not-planned";
    case "DUPLICATE":
      return "duplicate";
    default:
      return null;
  }
}

function normalizeInboxPullRequest(
  raw: Schema.Schema.Type<typeof RawInboxPullRequestSchema>,
): GitHubInboxPullRequest {
  return {
    number: raw.number,
    title: raw.title,
    url: raw.url,
    author: normalizeActor(raw.author),
    headBranch: raw.headRefName,
    baseBranch: raw.baseRefName,
    state: normalizePullRequestState(raw),
    isDraft: raw.isDraft === true,
    additions: nonNegativeCount(raw.additions),
    deletions: nonNegativeCount(raw.deletions),
    createdAt: raw.createdAt,
    updatedAt: raw.updatedAt,
    reviewDecision: raw.reviewDecision?.trim() || null,
    // Only User review requests have a login. A Team slug is not a viewer identity; team
    // requests reach the viewer through the review-requested search instead.
    reviewRequestLogins: graphQlNodes(raw.reviewRequests).flatMap((request) => {
      const reviewer = request.requestedReviewer;
      if (!reviewer || reviewer.__typename === "Team") return [];
      const login = reviewer.login?.trim() || null;
      return login ? [login] : [];
    }),
    labels: normalizeLabels(graphQlNodes(raw.labels)),
    mergeability: normalizePullRequestMergeability(raw.mergeable),
    stack:
      raw.stack && raw.stackEntry && raw.stackEntry.position <= raw.stack.size
        ? {
            number: raw.stack.number,
            size: raw.stack.size,
            position: raw.stackEntry.position,
            baseBranch: raw.stack.baseRefName,
          }
        : null,
    commentCount: nonNegativeCount(raw.comments?.totalCount),
    assignees: normalizeInboxActors(raw.assignees),
  };
}

function normalizeInboxIssue(
  raw: Schema.Schema.Type<typeof RawInboxIssueSchema>,
): GitHubInboxIssue {
  const state = normalizeIssueState(raw.state);
  return {
    number: raw.number,
    title: raw.title,
    url: raw.url,
    author: normalizeActor(raw.author),
    state,
    stateReason: normalizeIssueStateReason(state, raw.stateReason),
    labels: normalizeLabels(graphQlNodes(raw.labels)),
    assignees: normalizeInboxActors(raw.assignees),
    commentCount: nonNegativeCount(raw.comments?.totalCount),
    createdAt: raw.createdAt,
    updatedAt: raw.updatedAt,
    closedAt: raw.closedAt?.trim() || null,
  };
}

/** Decode one search or connection node. Malformed nodes are dropped so one GitHub oddity cannot
 * hide the healthy rows beside it; callers measure truncation from the raw counts. */
function decodeInboxNode(node: unknown): GitHubInboxRemoteItem | null {
  const typename =
    typeof node === "object" && node !== null && "__typename" in node
      ? (node as { __typename?: unknown }).__typename
      : undefined;
  try {
    if (typename === "PullRequest") {
      return {
        kind: "pullRequest",
        item: normalizeInboxPullRequest(decodeRawInboxPullRequest(node)),
      };
    }
    if (typename === "Issue") {
      return { kind: "issue", item: normalizeInboxIssue(decodeRawInboxIssue(node)) };
    }
  } catch {
    return null;
  }
  return null;
}

function normalizeGraphQlRateLimit(
  raw: Schema.Schema.Type<typeof RawGraphQlRateLimitSchema> | null | undefined,
): GitHubGraphQlRateLimit | null {
  const remaining = raw?.remaining;
  const resetAt = raw?.resetAt?.trim();
  if (typeof remaining !== "number" || !Number.isFinite(remaining) || !resetAt) return null;
  return {
    cost: typeof raw?.cost === "number" && Number.isFinite(raw.cost) ? raw.cost : 0,
    remaining: Math.max(0, Math.floor(remaining)),
    resetAt,
  };
}

function graphQlErrorFailure(
  operation: string,
  errors: ReadonlyArray<Schema.Schema.Type<typeof RawGraphQlPathErrorSchema> | null>,
): GitHubCliError | null {
  const present = errors.filter((error) => error !== null);
  if (present.length === 0) return null;
  const detail = getGraphQlErrorDetail({ errors: present }) ?? "GitHub GraphQL returned errors.";
  const rateLimited = present.some(
    (error) =>
      error.type === "RATE_LIMITED" ||
      error.type === "RATE_LIMIT" ||
      isGitHubRateLimitMessage(error.message ?? ""),
  );
  return new GitHubCliError({
    operation,
    detail: rateLimited
      ? "GitHub rate limit reached. Synara will retry after the limit resets."
      : detail,
    reason: rateLimited ? "rate-limited" : "other",
  });
}

/** True when GitHub rejected the optional stack fields rather than the request itself. */
export function isGitHubStackFieldUnsupported(error: GitHubCliError): boolean {
  return /\b(stackEntry|stack)\b[^\n]*doesn't exist|doesn't exist on type[^\n]*\b(stackEntry|stack)\b/i.test(
    error.detail,
  );
}

function graphQlNodeNumber(node: unknown): number[] {
  const number =
    typeof node === "object" && node !== null && "number" in node
      ? (node as { number?: unknown }).number
      : undefined;
  return typeof number === "number" && Number.isInteger(number) && number > 0 ? [number] : [];
}

function graphQlCount(value: number | null | undefined, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? Math.max(0, value) : fallback;
}

/**
 * Decode + normalize the inbox lists response. Exported so the test fake parses fixtures
 * through the same schema and normalization as the live layer.
 */
export function decodeRepositoryInboxJson(
  raw: string,
): Effect.Effect<GitHubRepositoryInboxLists, GitHubCliError> {
  return decodeGitHubJson(
    raw.trim(),
    RawRepositoryInboxResponseSchema,
    "listRepositoryInbox",
    "GitHub CLI returned invalid inbox JSON.",
  ).pipe(
    Effect.flatMap((response) => {
      const failure = graphQlErrorFailure("listRepositoryInbox", response.errors ?? []);
      if (failure) return Effect.fail(failure);
      const data = response.data;
      const repository = data?.repository;
      const viewer = data?.viewer?.login;
      if (!data || !repository || !viewer) {
        return Effect.fail(
          new GitHubCliError({
            operation: "listRepositoryInbox",
            detail: "GitHub returned an incomplete inbox response.",
            reason: "other",
          }),
        );
      }

      const rawPullRequests = repository.pullRequests?.nodes ?? [];
      const rawIssues = repository.issues?.nodes ?? [];
      const pullRequests = new Map<number, GitHubInboxPullRequest>();
      const issues = new Map<number, GitHubInboxIssue>();
      const add = (item: GitHubInboxRemoteItem | null) => {
        if (item?.kind === "pullRequest" && !pullRequests.has(item.item.number)) {
          pullRequests.set(item.item.number, item.item);
        } else if (item?.kind === "issue" && !issues.has(item.item.number)) {
          issues.set(item.item.number, item.item);
        }
      };
      for (const node of rawPullRequests) add(decodeInboxNode(node));
      for (const node of rawIssues) add(decodeInboxNode(node));

      const reviewRequestedNumbers = (data.reviewRequested?.nodes ?? []).flatMap(graphQlNodeNumber);

      return Effect.succeed({
        viewer,
        pullRequests: [...pullRequests.values()],
        issues: [...issues.values()],
        // Measured against the raw node count, before tolerant decoding drops malformed rows.
        truncatedPullRequests:
          graphQlCount(repository.pullRequests?.totalCount, rawPullRequests.length) >
          rawPullRequests.length,
        truncatedIssues:
          graphQlCount(repository.issues?.totalCount, rawIssues.length) > rawIssues.length,
        totalPullRequests: graphQlCount(
          repository.pullRequests?.totalCount,
          rawPullRequests.length,
        ),
        totalIssues: graphQlCount(repository.issues?.totalCount, rawIssues.length),
        reviewRequestedNumbers,
        reviewRequestedCount: graphQlCount(
          data.reviewRequested?.issueCount,
          reviewRequestedNumbers.length,
        ),
        rateLimit: normalizeGraphQlRateLimit(data.rateLimit),
      } satisfies GitHubRepositoryInboxLists);
    }),
  );
}

/** Decode {@link buildGitHubInboxInvolvementQuery}. Every matched number counts as involvement,
 * even when its node is malformed and dropped from `items`. */
export function decodeRepositoryInvolvementJson(
  raw: string,
): Effect.Effect<GitHubRepositoryInboxInvolvement, GitHubCliError> {
  return decodeGitHubJson(
    raw.trim(),
    RawRepositoryInvolvementResponseSchema,
    "listRepositoryInboxInvolvement",
    "GitHub CLI returned invalid inbox involvement JSON.",
  ).pipe(
    Effect.flatMap((response) => {
      const failure = graphQlErrorFailure("listRepositoryInboxInvolvement", response.errors ?? []);
      if (failure) return Effect.fail(failure);
      const data = response.data;
      if (!data?.mine) {
        return Effect.fail(
          new GitHubCliError({
            operation: "listRepositoryInboxInvolvement",
            detail: "GitHub returned an incomplete inbox involvement response.",
            reason: "other",
          }),
        );
      }
      const involvedNumbers = new Set<number>();
      const items: GitHubInboxRemoteItem[] = [];
      for (const node of data.mine.nodes ?? []) {
        const typename =
          typeof node === "object" && node !== null && "__typename" in node
            ? (node as { __typename?: unknown }).__typename
            : undefined;
        if (typename !== "PullRequest" && typename !== "Issue") continue;
        for (const number of graphQlNodeNumber(node)) involvedNumbers.add(number);
        const item = decodeInboxNode(node);
        if (item) items.push(item);
      }
      return Effect.succeed({
        items,
        involvedNumbers: [...involvedNumbers],
        rateLimit: normalizeGraphQlRateLimit(data.rateLimit),
      } satisfies GitHubRepositoryInboxInvolvement);
    }),
  );
}

/** Decode {@link buildGitHubInboxItemsQuery}. Only a NOT_FOUND error whose path names one alias
 * marks that number missing; any other GraphQL error fails the lookup as a whole. */
export function decodeRepositoryInboxItemsJson(
  raw: string,
  numbers: ReadonlyArray<number>,
): Effect.Effect<ReadonlyMap<number, GitHubRepositoryInboxLookup>, GitHubCliError> {
  return decodeGitHubJson(
    raw.trim(),
    RawRepositoryInboxItemsResponseSchema,
    "getRepositoryInboxItems",
    "GitHub CLI returned invalid inbox item JSON.",
  ).pipe(
    Effect.flatMap((response) => {
      const notFound = new Set<number>();
      const otherErrors = (response.errors ?? []).filter((error) => {
        if (!error) return false;
        const alias = error.path?.[1];
        const match = typeof alias === "string" ? /^item_(\d+)$/.exec(alias) : null;
        if (error.type === "NOT_FOUND" && error.path?.[0] === "repository" && match) {
          notFound.add(Number(match[1]));
          return false;
        }
        return true;
      });
      const failure = graphQlErrorFailure("getRepositoryInboxItems", otherErrors);
      if (failure) return Effect.fail(failure);
      const repository = response.data?.repository;
      if (!repository) {
        return Effect.fail(
          new GitHubCliError({
            operation: "getRepositoryInboxItems",
            detail: "GitHub returned an incomplete inbox item response.",
            reason: "other",
          }),
        );
      }
      const results = new Map<number, GitHubRepositoryInboxLookup>();
      for (const number of numbers) {
        const item = decodeInboxNode(repository[`item_${number}`]);
        if (item && item.item.number === number) {
          results.set(number, { _tag: "found", item });
        } else if (notFound.has(number)) {
          results.set(number, { _tag: "not-found" });
        }
        // Anything else (a malformed node) is left out: absence is not proof of deletion.
      }
      return Effect.succeed(results);
    }),
  );
}

const RawIssueDetailSchema = Schema.Struct({
  number: PositiveInt,
  title: TrimmedNonEmptyString,
  url: TrimmedNonEmptyString,
  body: Schema.optional(Schema.NullOr(Schema.String)),
  state: Schema.optional(Schema.NullOr(Schema.String)),
  stateReason: Schema.optional(Schema.NullOr(Schema.String)),
  author: Schema.optional(Schema.NullOr(RawActorSchema)),
  assignees: rawGraphQlNodes(RawActorSchema),
  labels: rawGraphQlNodes(RawLabelSchema),
  comments: Schema.Struct({
    nodes: Schema.Array(Schema.NullOr(RawIssueCommentSchema)),
    totalCount: Schema.Number,
    pageInfo: Schema.Struct({ hasNextPage: Schema.Boolean }),
  }),
  createdAt: TrimmedNonEmptyString,
  updatedAt: TrimmedNonEmptyString,
  closedAt: Schema.optional(Schema.NullOr(Schema.String)),
});
const RawIssueDetailResponseSchema = Schema.Struct({
  data: Schema.Struct({ repository: Schema.Struct({ issue: RawIssueDetailSchema }) }),
});

// Read the connection metadata alongside its first page. `gh issue view --json comments`
// discards totalCount/pageInfo, so a full page cannot distinguish 100 comments from 101.
const ISSUE_DETAIL_QUERY = `query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    issue(number: $number) {
      number title url body state stateReason createdAt updatedAt closedAt
      author { login avatarUrl url ... on User { name } }
      assignees(first: 100) { nodes { login avatarUrl url name } }
      labels(first: 100) { nodes { name color } }
      comments(first: 100) {
        totalCount pageInfo { hasNextPage }
        nodes { id body url createdAt author { login avatarUrl url ... on User { name } } }
      }
    }
  }
}`;

function normalizeIssueDetail(
  raw: Schema.Schema.Type<typeof RawIssueDetailSchema>,
): GitHubIssueDetailData {
  const state = normalizeIssueState(raw.state);
  const comments = normalizeDetailComments({
    comments: raw.comments.nodes.filter((node) => node !== null),
  });
  return {
    number: raw.number,
    title: raw.title,
    url: raw.url,
    author: normalizeActor(raw.author),
    state,
    stateReason: normalizeIssueStateReason(state, raw.stateReason),
    labels: normalizeLabels((raw.labels.nodes ?? []).filter((node) => node !== null)),
    assignees: (raw.assignees.nodes ?? []).flatMap((actor) => {
      const normalized = normalizeActor(actor);
      return normalized ? [normalized] : [];
    }),
    commentCount: raw.comments.totalCount,
    createdAt: raw.createdAt,
    updatedAt: raw.updatedAt,
    closedAt: raw.closedAt?.trim() || null,
    body: raw.body ?? "",
    comments: comments.toSorted((left, right) => left.createdAt.localeCompare(right.createdAt)),
    commentsTruncated:
      raw.comments.pageInfo.hasNextPage || comments.length < raw.comments.totalCount,
  };
}

/** HTTP status line and ETag from `gh api -i` output. */
export function parseGitHubApiIncludeHeaders(stdout: string): {
  readonly status: number | null;
  readonly etag: string | null;
} {
  const headerBlock = stdout.split(/\r?\n\r?\n/, 1)[0] ?? "";
  const lines = headerBlock.split(/\r?\n/);
  const statusMatch = /^HTTP\/[\d.]+\s+(\d{3})\b/.exec(lines[0]?.trim() ?? "");
  let etag: string | null = null;
  for (const line of lines.slice(1)) {
    const match = /^etag:\s*(.+)$/i.exec(line.trim());
    if (match?.[1]) {
      etag = match[1].trim();
      break;
    }
  }
  return { status: statusMatch?.[1] ? Number(statusMatch[1]) : null, etag };
}

function normalizeRepositoryCloneUrls(
  raw: Schema.Schema.Type<typeof RawGitHubRepositoryCloneUrlsSchema>,
): GitHubRepositoryCloneUrls {
  return {
    nameWithOwner: raw.nameWithOwner,
    url: raw.url,
    sshUrl: raw.sshUrl,
  };
}

function decodeGitHubJson<S extends Schema.Top>(
  raw: string,
  schema: S,
  operation:
    | "listOpenPullRequests"
    | "listPullRequests"
    | "getPullRequest"
    | "getRepositoryCloneUrls"
    | "getPullRequestWithChecks"
    | "getPullRequestReviewComments"
    | "getPullRequestStack"
    | "listRepositoryInbox"
    | "listRepositoryInboxInvolvement"
    | "getRepositoryInboxItems"
    | "getPullRequestDetail"
    | "getIssueDetail"
    | "getRepositoryMergeCapabilities"
    | "runPullRequestAction",
  invalidDetail: string,
): Effect.Effect<S["Type"], GitHubCliError, S["DecodingServices"]> {
  return Schema.decodeEffect(Schema.fromJsonString(schema))(raw).pipe(
    Effect.mapError(
      (error) =>
        new GitHubCliError({
          operation,
          detail: error instanceof Error ? `${invalidDetail}: ${error.message}` : invalidDetail,
          cause: error,
        }),
    ),
  );
}

const decodeRawPullRequestEntry = Schema.decodeUnknownSync(RawGitHubPullRequestSchema);

/**
 * Decode + normalize a `gh pr list --json` payload. Exported so test fakes parse fixtures
 * through the exact same schema/normalization as the live layer instead of re-implementing it.
 *
 * Entries are decoded individually: one malformed PR (a gh quirk or API oddity) must not
 * hide the healthy PRs in the same list. Only a payload that is not a JSON array fails.
 */
export function decodePullRequestListJson(
  raw: string,
  operation: "listOpenPullRequests" | "listPullRequests" = "listPullRequests",
): Effect.Effect<ReadonlyArray<GitHubPullRequestSummary>, GitHubCliError> {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return Effect.succeed([]);
  }
  return decodeGitHubJson(
    trimmed,
    Schema.Array(Schema.Unknown),
    operation,
    "GitHub CLI returned invalid PR list JSON.",
  ).pipe(
    Effect.map((entries) =>
      entries.flatMap((entry) => {
        try {
          return [normalizePullRequestSummary(decodeRawPullRequestEntry(entry))];
        } catch {
          return [];
        }
      }),
    ),
  );
}

// Git status and thread PR badges are re-read on every file-change/turn invalidation, and each
// read is a GraphQL-backed `gh` call. A short shared TTL keeps those event storms from draining
// the account's hourly GitHub budget while staying fresher than any client poll interval.
const PULL_REQUEST_LOOKUP_CACHE_TTL_MS = 20_000;
const PULL_REQUEST_LOOKUP_CACHE_MAX_ENTRIES = 256;

const makeGitHubCli = Effect.gen(function* () {
  const pullRequestLookupCache = yield* makeKeyedSingleFlightCache<
    GitHubPullRequestSummary,
    GitHubCliError
  >({
    maxEntries: PULL_REQUEST_LOOKUP_CACHE_MAX_ENTRIES,
    ttlMs: PULL_REQUEST_LOOKUP_CACHE_TTL_MS,
  });
  const pullRequestHeadListCache = yield* makeKeyedSingleFlightCache<
    ReadonlyArray<GitHubPullRequestSummary>,
    GitHubCliError
  >({
    maxEntries: PULL_REQUEST_LOOKUP_CACHE_MAX_ENTRIES,
    ttlMs: PULL_REQUEST_LOOKUP_CACHE_TTL_MS,
  });
  // Mutations can change any cached summary (state, draft, base), so they drop everything rather
  // than guess which references and head selectors alias the mutated pull request.
  const invalidatePullRequestLookups = Effect.all(
    [pullRequestLookupCache.invalidateAll, pullRequestHeadListCache.invalidateAll],
    { discard: true },
  );

  const readGate = makeGitHubReadGate();

  // Flipped once if GitHub ever rejects the optional stack fields, so later inbox reads skip them
  // instead of failing and retrying on every poll.
  let inboxStackFieldsSupported = true;

  const execute: GitHubCliShape["execute"] = (input) =>
    Effect.tryPromise({
      try: (signal) =>
        runProcess("gh", input.args, {
          cwd: input.cwd,
          timeoutMs: input.timeoutMs ?? DEFAULT_TIMEOUT_MS,
          signal,
          // Repository discovery accepts GitHub.com remotes only. Pin the CLI host as well so a
          // caller-level GH_HOST override cannot redirect commands that lack a --hostname flag.
          env: { ...process.env, ...input.env, GH_HOST: GITHUB_HOST },
          ...(input.maxBufferBytes !== undefined ? { maxBufferBytes: input.maxBufferBytes } : {}),
          ...(input.outputMode !== undefined ? { outputMode: input.outputMode } : {}),
          ...(input.allowNonZeroExit !== undefined
            ? { allowNonZeroExit: input.allowNonZeroExit }
            : {}),
          ...(input.stdin !== undefined ? { stdin: input.stdin } : {}),
          ...(input.onStdoutChunk !== undefined ? { onStdoutChunk: input.onStdoutChunk } : {}),
          ...(input.onStderrChunk !== undefined ? { onStderrChunk: input.onStderrChunk } : {}),
        }),
      catch: (error) => normalizeGitHubCliError("execute", error),
      // Every command reports here, mutations included, so a limit hit by any of them pauses reads.
    }).pipe(Effect.tapError((error) => Effect.sync(() => readGate.noteFailure(error))));

  const PULL_REQUEST_DIFF_TOO_LARGE_PATTERN = /exceeded the maximum number of files|too_large/i;
  const PULL_REQUEST_DIFF_MISSING_OBJECT_PATTERN =
    /bad object|unknown revision|not a valid object name|no merge base|bad revision/i;
  const PULL_REQUEST_DIFF_NO_MERGE_BASE_PATTERN = /no merge base/i;
  // Deepen incrementally instead of turning an intentionally shallow checkout into a full clone.
  // Additional fetched history is bounded to 1,344 generations per oversized-diff recovery.
  const PULL_REQUEST_DIFF_INITIAL_DEEPEN = 64;
  const PULL_REQUEST_DIFF_DEEPEN_STEPS = [256, 1_024] as const;

  const runGit = (gitInput: {
    cwd: string;
    args: readonly string[];
    maxBufferBytes?: number;
    outputMode?: "error" | "truncate";
    timeoutMs?: number;
  }) =>
    Effect.tryPromise({
      try: (signal) =>
        runProcess("git", gitInput.args, {
          cwd: gitInput.cwd,
          timeoutMs: gitInput.timeoutMs ?? DEFAULT_TIMEOUT_MS,
          signal,
          // Never let git block on an interactive credential prompt; fail instead so the
          // caller can surface the error.
          env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
          ...(gitInput.maxBufferBytes !== undefined
            ? { maxBufferBytes: gitInput.maxBufferBytes }
            : {}),
          ...(gitInput.outputMode !== undefined ? { outputMode: gitInput.outputMode } : {}),
        }),
      catch: (error) => normalizeGitHubCliError("execute", error),
    });

  const repositoryFromConfiguredRemoteUrl = (remoteUrl: string): string | null => {
    const direct = parseGitHubRepositoryNameWithOwnerFromRemoteUrl(remoteUrl);
    if (direct) return direct;
    try {
      const parsed = new URL(remoteUrl);
      if (!parsed.username && !parsed.password) return null;
      parsed.username = "";
      parsed.password = "";
      return parseGitHubRepositoryNameWithOwnerFromRemoteUrl(parsed.toString());
    } catch {
      return null;
    }
  };

  // Prefer the name of a configured remote that already points at the repository. Git resolves its
  // URL and credentials internally, so an HTTPS token embedded in remote config never enters argv
  // or process-runner error text. `--` makes the name an operand; suspicious leading-dash names are
  // ignored entirely and use the anonymous HTTPS fallback instead.
  const resolvePullRequestFetchSource = (cwd: string, repository: string) =>
    runGit({ cwd, args: ["remote", "-v"] }).pipe(
      Effect.map((result) => {
        const target = repository.toLowerCase();
        for (const line of result.stdout.split("\n")) {
          const match = /^(\S+)\t(\S+)\s+\(fetch\)$/.exec(line);
          const remoteName = match?.[1];
          const remoteUrl = match?.[2];
          if (!remoteName || !remoteUrl) continue;
          const parsed = repositoryFromConfiguredRemoteUrl(remoteUrl);
          if (parsed?.toLowerCase() === target && !remoteName.startsWith("-")) {
            return remoteName;
          }
        }
        return `https://github.com/${repository}.git`;
      }),
      Effect.catch(() => Effect.succeed(`https://github.com/${repository}.git`)),
    );

  // Local fallback for oversized pull request diffs: resolve the PR's base/head commits via
  // the REST API, diff them with `git diff base...head` (the same merge-base semantics the
  // GitHub diff uses), and fetch the advertised pull head ref plus the base branch first only
  // when the commits are not already in the local object database.
  const localPullRequestDiff = (
    cwd: string,
    repository: string,
    number: number,
  ): Effect.Effect<{ patch: string; truncated: boolean }, GitHubCliError> =>
    Effect.gen(function* () {
      const meta = yield* execute({
        cwd,
        args: [
          "api",
          "--hostname",
          GITHUB_HOST,
          `repos/${repository}/pulls/${number}`,
          "--jq",
          '[.base.ref, .base.sha, .head.sha] | join(" ")',
        ],
      });
      const [baseRef, baseSha, headSha] = meta.stdout.trim().split(/\s+/);
      if (!baseRef || !baseSha || !headSha) {
        return yield* Effect.fail(
          new GitHubCliError({
            operation: "getPullRequestDiff",
            detail: "Could not resolve the pull request's base and head commits.",
            reason: "other",
          }),
        );
      }
      const diff = runGit({
        cwd,
        args: [
          "diff",
          "--no-color",
          "--src-prefix=a/",
          "--dst-prefix=b/",
          `${baseSha}...${headSha}`,
        ],
        maxBufferBytes: PULL_REQUEST_DIFF_MAX_BYTES,
        outputMode: "truncate",
      });
      const fetchPullRequestRefs = (fetchSource: string, history?: { deepen: number }) =>
        runGit({
          cwd,
          args: [
            "fetch",
            "--quiet",
            ...(history === undefined ? [] : [`--deepen=${history.deepen}`]),
            "--",
            fetchSource,
            `refs/pull/${number}/head`,
            baseRef,
          ],
          timeoutMs: 120_000,
        });
      const deepenShallowHistoryAndDiff = (fetchSource: string, initialError: GitHubCliError) =>
        Effect.gen(function* () {
          let lastError = initialError;
          for (const deepenBy of PULL_REQUEST_DIFF_DEEPEN_STEPS) {
            yield* fetchPullRequestRefs(fetchSource, { deepen: deepenBy });
            const attempt = yield* diff.pipe(
              Effect.map((value) => ({ success: true as const, value })),
              Effect.catch((error) => Effect.succeed({ success: false as const, error })),
            );
            if (attempt.success) return attempt.value;
            lastError = attempt.error;
            if (!PULL_REQUEST_DIFF_NO_MERGE_BASE_PATTERN.test(lastError.detail)) {
              return yield* Effect.fail(lastError);
            }
          }
          return yield* Effect.fail(lastError);
        });
      const result = yield* diff.pipe(
        Effect.catch((error) =>
          // Fetch-and-retry only when the failure means the commits are absent locally;
          // timeouts, permission errors, or an unrelated git failure must surface as-is.
          !PULL_REQUEST_DIFF_MISSING_OBJECT_PATTERN.test(error.detail)
            ? Effect.fail(error)
            : resolvePullRequestFetchSource(cwd, repository).pipe(
                Effect.flatMap((fetchSource) =>
                  runGit({ cwd, args: ["rev-parse", "--is-shallow-repository"] }).pipe(
                    Effect.flatMap((shallowResult) => {
                      const isShallow = shallowResult.stdout.trim() === "true";
                      return fetchPullRequestRefs(
                        fetchSource,
                        isShallow ? { deepen: PULL_REQUEST_DIFF_INITIAL_DEEPEN } : undefined,
                      ).pipe(
                        Effect.flatMap(() =>
                          diff.pipe(
                            Effect.catch((retryError) =>
                              isShallow &&
                              PULL_REQUEST_DIFF_NO_MERGE_BASE_PATTERN.test(retryError.detail)
                                ? deepenShallowHistoryAndDiff(fetchSource, retryError)
                                : Effect.fail(retryError),
                            ),
                          ),
                        ),
                      );
                    }),
                  ),
                ),
              ),
        ),
      );
      return { patch: result.stdout, truncated: result.stdoutTruncated === true };
    });

  const validateRepository = (
    repository: string,
    operation: string,
  ): Effect.Effect<string, GitHubCliError> => {
    const normalized = repository.trim();
    return isValidGitHubRepositoryNameWithOwner(normalized)
      ? Effect.succeed(normalized)
      : Effect.fail(
          new GitHubCliError({
            operation,
            detail: "Invalid GitHub repository identity.",
            reason: "other",
          }),
        );
  };
  const repositorySelector = (repository: string) => `${GITHUB_HOST}/${repository}`;

  // One implementation behind both list methods so the field list, decoding, and
  // normalization cannot drift between the open-only and any-state lookups.
  const listPullRequestsWithState = (
    input: { readonly cwd: string; readonly headSelector: string; readonly limit?: number },
    options: {
      readonly state: "open" | "all";
      readonly defaultLimit: number;
      readonly operation: "listOpenPullRequests" | "listPullRequests";
    },
  ) =>
    execute({
      cwd: input.cwd,
      args: [
        "pr",
        "list",
        "--head",
        input.headSelector,
        "--state",
        options.state,
        "--limit",
        String(input.limit ?? options.defaultLimit),
        "--json",
        PULL_REQUEST_SUMMARY_JSON_FIELDS,
      ],
    }).pipe(
      Effect.flatMap((result) => decodePullRequestListJson(result.stdout, options.operation)),
    );

  const decodeAsyncMergeResult = (result: Awaited<ReturnType<typeof runProcess>>) => {
    if (result.timedOut) {
      return Effect.fail(
        new GitHubCliError({
          operation: "runPullRequestAction",
          detail: "GitHub's asynchronous merge request timed out.",
          reason: "other",
        }),
      );
    }
    if (!result.stdout.trim()) {
      return Effect.fail(
        new GitHubCliError({
          operation: "runPullRequestAction",
          detail:
            result.stderr.trim() ||
            `GitHub returned an empty asynchronous merge response (command exit ${result.code ?? "unknown"}).`,
          reason: "other",
        }),
      );
    }
    return decodeGitHubJson(
      result.stdout.trim(),
      RawAsyncMergeResultSchema,
      "runPullRequestAction",
      "GitHub returned an invalid asynchronous merge response.",
    );
  };

  const runAsyncPullRequestMerge = (input: {
    readonly cwd: string;
    readonly repository: string;
    readonly number: number;
    readonly mergeMethod: "merge" | "squash" | "rebase";
  }): Effect.Effect<
    { readonly mergeOutcome: "merged" | "enqueued" | "unavailable" },
    GitHubCliError
  > =>
    Effect.gen(function* () {
      const endpoint = `repos/${input.repository}/pulls/${input.number}/merge-async`;
      const submission = yield* execute({
        cwd: input.cwd,
        args: ["api", "--hostname", GITHUB_HOST, "--method", "PUT", endpoint, "--input", "-"],
        stdin: JSON.stringify({ merge_method: input.mergeMethod, merge_action: "default" }),
        // A duplicate in-flight request is HTTP 409 but returns the existing UUID, while a
        // closed/draft PR is HTTP 400 with a terminal `failed` result. Both bodies are useful.
        allowNonZeroExit: true,
      });
      if (
        submission.code !== 0 &&
        /(?:HTTP\s+404|not found)/i.test(`${submission.stdout}\n${submission.stderr}`)
      ) {
        // Async merge is a stacked-PR preview API. A repository without the preview returns 404;
        // its standalone PRs must retain the existing synchronous merge path.
        return { mergeOutcome: "unavailable" };
      }
      let result = yield* decodeAsyncMergeResult(submission);

      for (let pollCount = 0; pollCount <= PULL_REQUEST_ASYNC_MERGE_POLL_LIMIT; pollCount += 1) {
        switch (result.status) {
          case "merged":
            return { mergeOutcome: "merged" };
          case "enqueued":
            return { mergeOutcome: "enqueued" };
          case "failed":
            return yield* Effect.fail(
              new GitHubCliError({
                operation: "runPullRequestAction",
                detail:
                  result.details.message?.trim() || "GitHub could not merge the pull request.",
                reason: "other",
              }),
            );
          case "pending": {
            const uuid = result.details.uuid?.trim();
            if (!uuid) {
              return yield* Effect.fail(
                new GitHubCliError({
                  operation: "runPullRequestAction",
                  detail: "GitHub returned a pending merge request without an identifier.",
                  reason: "other",
                }),
              );
            }
            if (pollCount === PULL_REQUEST_ASYNC_MERGE_POLL_LIMIT) break;
            yield* Effect.sleep("1 second");
            result = yield* execute({
              cwd: input.cwd,
              args: ["api", "--hostname", GITHUB_HOST, `${endpoint}/${uuid}`],
            }).pipe(Effect.flatMap(decodeAsyncMergeResult));
            break;
          }
        }
      }

      return yield* Effect.fail(
        new GitHubCliError({
          operation: "runPullRequestAction",
          detail: "GitHub's asynchronous merge did not finish within five minutes.",
          reason: "other",
        }),
      );
    });

  // Both inbox documents carry the stack fields. The first rejection turns them off for every
  // later inbox read, and the rejected request is retried once without them.
  const runInboxGraphQl = <A>(
    cwd: string,
    fieldArgs: (includeStacks: boolean) => ReadonlyArray<string>,
    decode: (stdout: string) => Effect.Effect<A, GitHubCliError>,
  ): Effect.Effect<A, GitHubCliError> => {
    const run = (includeStacks: boolean) =>
      execute({
        cwd,
        args: ["api", "graphql", "--hostname", GITHUB_HOST, "-f", ...fieldArgs(includeStacks)],
      }).pipe(Effect.flatMap((result) => decode(result.stdout)));
    if (!inboxStackFieldsSupported) return run(false);
    return run(true).pipe(
      Effect.catch((error) => {
        if (!isGitHubStackFieldUnsupported(error)) return Effect.fail(error);
        inboxStackFieldsSupported = false;
        return run(false);
      }),
    );
  };

  const WORK_ITEM_JSON_FIELDS = "number,title,url,state,body,updatedAt,createdAt";
  // Interactive composer search: both per-kind gh calls share this explicit
  // ceiling so a hung request degrades instead of blocking the dialog.
  const WORK_ITEM_SEARCH_TIMEOUT_MS = 10_000;

  function normalizeWorkItemState(state: string): "open" | "closed" | "merged" | null {
    const upper = state.toUpperCase();
    if (upper === "MERGED") return "merged";
    if (upper === "CLOSED") return "closed";
    if (upper === "OPEN") return "open";
    return null;
  }

  function excerptWorkItemBody(body: string | null | undefined): string {
    const text = (body ?? "").trim();
    if (text.length <= 500) return text;
    return `${text.slice(0, 497)}...`;
  }

  function parseWorkItem(raw: unknown, kind: "issue" | "pull-request"): WorkItemAttachment | null {
    if (!raw || typeof raw !== "object") return null;
    const item = raw as Record<string, unknown>;
    const number = typeof item.number === "number" ? item.number : Number(item.number);
    if (!Number.isFinite(number) || number <= 0) return null;
    const title = typeof item.title === "string" ? item.title.trim() : "";
    if (title.length === 0) return null;
    const url = typeof item.url === "string" ? item.url.trim() : "";
    if (url.length === 0) return null;
    const state = normalizeWorkItemState(typeof item.state === "string" ? item.state : "");
    // Timestamps are required: fabricating one would float the row to the top of
    // the recency sort, so malformed rows are dropped instead.
    const createdAt = typeof item.createdAt === "string" ? item.createdAt : "";
    const updatedAt = typeof item.updatedAt === "string" ? item.updatedAt : "";
    if (createdAt.length === 0 || updatedAt.length === 0 || state === null) return null;
    const attachment: WorkItemAttachment = {
      kind,
      number,
      title,
      state,
      url,
      bodyExcerpt: excerptWorkItemBody(typeof item.body === "string" ? item.body : ""),
      createdAt,
      updatedAt,
    };
    try {
      return Schema.decodeUnknownSync(WorkItemAttachment)(attachment);
    } catch {
      return null;
    }
  }

  function parseWorkItemList(
    raw: string,
    kind: "issue" | "pull-request",
  ): { items: WorkItemAttachment[]; degraded: boolean } {
    try {
      const parsed: unknown = JSON.parse(raw);
      if (!Array.isArray(parsed)) return { items: [], degraded: true };
      const items = parsed.flatMap((entry) => {
        const item = parseWorkItem(entry, kind);
        return item ? [item] : [];
      });
      return { items, degraded: items.length !== parsed.length };
    } catch {
      return { items: [], degraded: true };
    }
  }

  function buildWorkItemSearchArgs(
    kind: "issue" | "pull-request",
    input: { repository: string; query?: string; limit?: number },
  ): string[] {
    const query = input.query ?? "";
    const limit = input.limit ?? 20;
    if (query.length === 0) {
      return [
        kind === "issue" ? "issue" : "pr",
        "list",
        "--repo",
        input.repository,
        "--state",
        "open",
        "--search",
        "sort:updated-desc",
        "--limit",
        String(limit),
        "--json",
        WORK_ITEM_JSON_FIELDS,
      ];
    }
    // Flags come first and the query is passed after `--` so a query that starts
    // with "-" is treated as search terms, never as gh flags.
    return [
      "search",
      kind === "issue" ? "issues" : "prs",
      "--repo",
      input.repository,
      "--state",
      "open",
      "--limit",
      String(limit),
      "--json",
      WORK_ITEM_JSON_FIELDS,
      "--",
      query,
    ];
  }

  function runWorkItemSearch(
    kind: "issue" | "pull-request",
    input: { cwd: string; repository: string; query?: string; limit?: number },
  ): Effect.Effect<{ items: WorkItemAttachment[]; degraded: boolean }, GitHubCliError> {
    return execute({
      cwd: input.cwd,
      args: buildWorkItemSearchArgs(kind, input),
      // Composer search is interactive: a hung gh call must fail fast into the
      // degraded path instead of holding the dialog for the full default 30s.
      timeoutMs: WORK_ITEM_SEARCH_TIMEOUT_MS,
    }).pipe(
      Effect.map((result) => parseWorkItemList(result.stdout, kind)),
      Effect.catch((error) => {
        if (
          error instanceof GitHubCliError &&
          (error.reason === "not-installed" || error.reason === "not-authenticated")
        ) {
          return Effect.fail(error);
        }
        // Transient failures (network, rate limits, timeouts) degrade the result
        // instead of failing the whole search.
        return Effect.succeed({ items: [], degraded: true });
      }),
    );
  }

  const searchWorkItems: GitHubCliShape["searchWorkItems"] = (input) =>
    Effect.gen(function* () {
      yield* validateRepository(input.repository, "searchWorkItems");
      const [issues, prs] = yield* Effect.all(
        [runWorkItemSearch("issue", input), runWorkItemSearch("pull-request", input)],
        { concurrency: 2 },
      );
      const combined = [...issues.items, ...prs.items].toSorted(
        (left, right) => new Date(right.updatedAt).getTime() - new Date(left.updatedAt).getTime(),
      );
      return {
        available: true,
        errorHint:
          issues.degraded || prs.degraded
            ? "Some GitHub results may be missing because a search request failed."
            : null,
        items: combined.slice(0, input.limit ?? 20),
      };
    }).pipe(
      Effect.catch((error) => {
        const hint =
          error instanceof GitHubCliError ? error.detail : "GitHub CLI is not available.";
        return Effect.succeed({
          available: false,
          errorHint: hint,
          items: [],
        });
      }),
    );

  const service: Omit<GitHubCliShape, "withRead"> = {
    execute,
    getViewerLogin: (input) =>
      execute({
        cwd: input.cwd,
        args: ["api", "user", "--hostname", GITHUB_HOST, "--jq", ".login"],
      }).pipe(
        Effect.flatMap((result) => {
          const login = result.stdout.trim();
          return login.length > 0
            ? Effect.succeed(login)
            : Effect.fail(
                new GitHubCliError({
                  operation: "getViewerLogin",
                  detail: "GitHub CLI returned an empty viewer login.",
                  reason: "other",
                }),
              );
        }),
      ),
    listRepositoryInbox: (input) =>
      validateRepository(input.repository, "listRepositoryInbox").pipe(
        Effect.flatMap((repository) =>
          runInboxGraphQl(
            input.cwd,
            (includeStacks) => [
              `query=${buildGitHubInboxQuery({ includeStacks, sort: input.sort ?? "updated" })}`,
              ...githubInboxQueryVariables(repository, input.state),
            ],
            decodeRepositoryInboxJson,
          ),
        ),
      ),
    listRepositoryInboxInvolvement: (input) =>
      validateRepository(input.repository, "listRepositoryInboxInvolvement").pipe(
        Effect.flatMap((repository) =>
          runInboxGraphQl(
            input.cwd,
            (includeStacks) => [
              `query=${buildGitHubInboxInvolvementQuery({ includeStacks })}`,
              ...githubInboxInvolvementQueryVariables(repository, input.state, input.sort),
            ],
            decodeRepositoryInvolvementJson,
          ),
        ),
      ),
    probeRepositoryInboxChanges: (input) =>
      validateRepository(input.repository, "probeRepositoryInboxChanges").pipe(
        Effect.flatMap((repository) =>
          execute({
            cwd: input.cwd,
            args: [
              "api",
              "--hostname",
              GITHUB_HOST,
              "-i",
              ...(input.etag ? ["-H", `If-None-Match: ${input.etag}`] : []),
              `repos/${repository}/issues?state=all&sort=updated&direction=desc&per_page=1`,
            ],
            // gh exits 1 on a 304; the status line from -i is the authoritative answer.
            allowNonZeroExit: true,
            maxBufferBytes: 1024 * 1024,
          }),
        ),
        Effect.flatMap((result): Effect.Effect<GitHubRepositoryChangeProbe, GitHubCliError> => {
          const { status, etag } = parseGitHubApiIncludeHeaders(result.stdout);
          if (status === 304 && input.etag) {
            return Effect.succeed({ changed: false });
          }
          if (status !== null && status >= 200 && status < 300) {
            return Effect.succeed({ changed: true, etag });
          }
          const statusLine = status === null ? "no HTTP status" : `HTTP ${status}`;
          return Effect.fail(
            normalizeGitHubCliError(
              "execute",
              new Error(`gh api change probe failed (${statusLine}). ${result.stderr.trim()}`),
            ),
          );
        }),
      ),
    getRepositoryInboxItems: (input) =>
      Effect.gen(function* () {
        const repository = yield* validateRepository(input.repository, "getRepositoryInboxItems");
        const numbers = [...new Set(input.numbers)].filter(
          (number) => Number.isInteger(number) && number > 0,
        );
        if (numbers.length === 0) return new Map<number, GitHubRepositoryInboxLookup>();
        const [owner = "", name = ""] = repository.split("/");
        const result = yield* execute({
          cwd: input.cwd,
          args: [
            "api",
            "graphql",
            "--hostname",
            GITHUB_HOST,
            "-f",
            `query=${buildGitHubInboxItemsQuery(numbers, { includeStacks: inboxStackFieldsSupported })}`,
            "-F",
            `owner=${owner}`,
            "-F",
            `name=${name}`,
          ],
          // A missing number makes gh exit 1 while stdout still carries the per-alias answer.
          allowNonZeroExit: true,
        });
        if (result.code !== 0 && !result.stdout.trim().startsWith("{")) {
          return yield* Effect.fail(
            normalizeGitHubCliError(
              "execute",
              new Error(result.stderr.trim() || `gh api graphql failed (code=${result.code}).`),
            ),
          );
        }
        return yield* decodeRepositoryInboxItemsJson(result.stdout, numbers);
      }),
    getIssueDetail: (input) =>
      validateRepository(input.repository, "getIssueDetail").pipe(
        Effect.flatMap((repository) => {
          const [owner = "", name = ""] = repository.split("/");
          return execute({
            cwd: input.cwd,
            args: [
              "api",
              "graphql",
              "--hostname",
              GITHUB_HOST,
              "-f",
              `query=${ISSUE_DETAIL_QUERY}`,
              "-F",
              `owner=${owner}`,
              "-F",
              `name=${name}`,
              "-F",
              `number=${input.number}`,
            ],
          });
        }),
        Effect.flatMap((result) =>
          decodeGitHubJson(
            result.stdout.trim(),
            RawIssueDetailResponseSchema,
            "getIssueDetail",
            "GitHub CLI returned invalid issue JSON.",
          ),
        ),
        Effect.map((response) => normalizeIssueDetail(response.data.repository.issue)),
      ),
    commentOnIssue: (input) =>
      validateRepository(input.repository, "commentOnIssue").pipe(
        Effect.flatMap((repository) =>
          // Body travels over stdin, never argv, exactly like pull request comments.
          execute({
            cwd: input.cwd,
            args: [
              "issue",
              "comment",
              String(input.number),
              "--repo",
              repositorySelector(repository),
              "--body-file",
              "-",
            ],
            stdin: input.body,
          }),
        ),
        Effect.asVoid,
      ),
    getPullRequestDetail: (input) =>
      validateRepository(input.repository, "getPullRequestDetail").pipe(
        Effect.flatMap((repository) =>
          execute({
            cwd: input.cwd,
            args: [
              "pr",
              "view",
              String(input.number),
              "--repo",
              repositorySelector(repository),
              "--json",
              PULL_REQUEST_DETAIL_JSON_FIELDS,
            ],
          }),
        ),
        Effect.flatMap((result) =>
          decodeGitHubJson(
            result.stdout.trim(),
            RawPullRequestDetailSchema,
            "getPullRequestDetail",
            "GitHub CLI returned invalid pull request detail JSON.",
          ),
        ),
        Effect.map(normalizePullRequestDetail),
      ),
    getPullRequestStack: (input) =>
      Effect.gen(function* () {
        const repository = yield* validateRepository(input.repository, "getPullRequestStack");
        const [owner = "", repo = ""] = repository.split("/");
        const loadPage = (after: string | null) =>
          Effect.gen(function* () {
            const result = yield* execute({
              cwd: input.cwd,
              args: [
                "api",
                "graphql",
                "--hostname",
                GITHUB_HOST,
                "-f",
                `query=${PULL_REQUEST_STACK_QUERY}`,
                "-F",
                `owner=${owner}`,
                "-F",
                `repo=${repo}`,
                "-F",
                `number=${input.number}`,
                "-F",
                `first=${PULL_REQUEST_STACK_ENTRY_LIMIT}`,
                ...(after ? ["-F", `after=${after}`] : []),
              ],
            });
            const page = yield* decodeGitHubJson(
              result.stdout.trim(),
              RawPullRequestStackResponseSchema,
              "getPullRequestStack",
              "GitHub CLI returned invalid pull request stack JSON.",
            );
            const graphQlErrorDetail = getGraphQlErrorDetail(page);
            if (graphQlErrorDetail) {
              return yield* Effect.fail(
                new GitHubCliError({
                  operation: "getPullRequestStack",
                  detail: graphQlErrorDetail,
                  reason: "other",
                }),
              );
            }
            return page;
          });

        const firstPage = yield* loadPage(null);
        const entries: Array<RawPullRequestStackEntry | null> = [];
        const seenCursors = new Set<string>();
        let page = firstPage;

        while (true) {
          entries.push(...(page.data?.repository?.pullRequest?.stack?.entries.nodes ?? []));
          const pageInfo = getPullRequestStackPageInfo(page);
          if (!pageInfo.hasNextPage) {
            break;
          }
          if (pageInfo.endCursor === null || seenCursors.has(pageInfo.endCursor)) {
            return yield* Effect.fail(
              new GitHubCliError({
                operation: "getPullRequestStack",
                detail: "GitHub returned invalid pull request stack pagination metadata.",
                reason: "other",
              }),
            );
          }
          seenCursors.add(pageInfo.endCursor);
          page = yield* loadPage(pageInfo.endCursor);
        }

        return yield* normalizePullRequestStack(firstPage, input.number, entries);
      }),
    getRepositoryMergeCapabilities: (input) =>
      validateRepository(input.repository, "getRepositoryMergeCapabilities").pipe(
        Effect.flatMap((repository) =>
          execute({
            cwd: input.cwd,
            args: [
              "repo",
              "view",
              repositorySelector(repository),
              "--json",
              "mergeCommitAllowed,squashMergeAllowed,rebaseMergeAllowed,deleteBranchOnMerge",
            ],
          }),
        ),
        Effect.flatMap((result) =>
          decodeGitHubJson(
            result.stdout.trim(),
            RawRepositoryMergeCapabilitiesSchema,
            "getRepositoryMergeCapabilities",
            "GitHub CLI returned invalid repository merge settings JSON.",
          ),
        ),
        Effect.map(
          (raw): PullRequestMergeCapabilities => ({
            merge: raw.mergeCommitAllowed,
            squash: raw.squashMergeAllowed,
            rebase: raw.rebaseMergeAllowed,
            deleteBranchOnMerge: raw.deleteBranchOnMerge,
          }),
        ),
      ),
    getPullRequestDiff: (input) =>
      validateRepository(input.repository, "getPullRequestDiff").pipe(
        Effect.flatMap((repository) =>
          execute({
            cwd: input.cwd,
            args: [
              "pr",
              "diff",
              String(input.number),
              "--repo",
              repositorySelector(repository),
              "--color",
              "never",
              "--patch",
            ],
            maxBufferBytes: PULL_REQUEST_DIFF_MAX_BYTES,
            outputMode: "truncate",
          }).pipe(
            Effect.map((result) => ({
              patch: result.stdout,
              truncated: result.stdoutTruncated === true,
            })),
            // GitHub's diff media type rejects pull requests touching more than 300 files
            // (HTTP 406 "diff exceeded the maximum number of files" / "too_large"). The
            // repository is checked out locally, so recover by producing the same merge-base
            // diff with git itself.
            Effect.catch((error) =>
              PULL_REQUEST_DIFF_TOO_LARGE_PATTERN.test(error.detail)
                ? localPullRequestDiff(input.cwd, repository, input.number)
                : Effect.fail(error),
            ),
          ),
        ),
      ),
    runPullRequestAction: (input) =>
      validateRepository(input.repository, "runPullRequestAction").pipe(
        Effect.flatMap(
          (
            repository,
          ): Effect.Effect<
            { readonly mergeOutcome: "merged" | "enqueued" | null },
            GitHubCliError
          > => {
            const reference = String(input.number);
            const repoArgs = ["--repo", repositorySelector(repository)];
            if (input.action === "merge") {
              return runAsyncPullRequestMerge({
                cwd: input.cwd,
                repository,
                number: input.number,
                mergeMethod: input.mergeMethod ?? "merge",
              }).pipe(
                Effect.flatMap((result) =>
                  result.mergeOutcome !== "unavailable"
                    ? Effect.succeed({ mergeOutcome: result.mergeOutcome })
                    : execute({
                        cwd: input.cwd,
                        args: [
                          "pr",
                          "merge",
                          reference,
                          ...repoArgs,
                          `--${input.mergeMethod ?? "merge"}`,
                        ],
                      }).pipe(Effect.as({ mergeOutcome: "merged" as const })),
                ),
              );
            }
            let args: string[];
            switch (input.action) {
              case "ready":
                args = ["pr", "ready", reference, ...repoArgs];
                break;
              case "draft":
                args = ["pr", "ready", reference, ...repoArgs, "--undo"];
                break;
              case "close":
                args = ["pr", "close", reference, ...repoArgs];
                break;
              case "reopen":
                args = ["pr", "reopen", reference, ...repoArgs];
                break;
            }
            return execute({ cwd: input.cwd, args }).pipe(
              Effect.as({ mergeOutcome: null } as const),
            );
          },
        ),
      ),
    commentOnPullRequest: (input) =>
      validateRepository(input.repository, "commentOnPullRequest").pipe(
        Effect.flatMap((repository) =>
          // Body travels over stdin (--body-file -): argv is visible in process listings and
          // is echoed back inside process-runner failure messages, so it must never carry
          // user-authored content.
          execute({
            cwd: input.cwd,
            args: [
              "pr",
              "comment",
              String(input.number),
              "--repo",
              repositorySelector(repository),
              "--body-file",
              "-",
            ],
            stdin: input.body,
          }),
        ),
        Effect.asVoid,
      ),
    listOpenPullRequests: (input) =>
      listPullRequestsWithState(input, {
        state: "open",
        defaultLimit: 1,
        operation: "listOpenPullRequests",
      }),
    listPullRequests: (input) =>
      listPullRequestsWithState(input, {
        state: "all",
        defaultLimit: 20,
        operation: "listPullRequests",
      }),
    getPullRequest: (input) =>
      execute({
        cwd: input.cwd,
        args: ["pr", "view", input.reference, "--json", PULL_REQUEST_SUMMARY_JSON_FIELDS],
      }).pipe(
        Effect.map((result) => result.stdout.trim()),
        Effect.flatMap((raw) =>
          decodeGitHubJson(
            raw,
            RawGitHubPullRequestSchema,
            "getPullRequest",
            "GitHub CLI returned invalid pull request JSON.",
          ),
        ),
        Effect.map(normalizePullRequestSummary),
      ),
    getPullRequestWithChecks: (input) =>
      execute({
        cwd: input.cwd,
        args: [
          "pr",
          "view",
          input.reference,
          "--json",
          `${PULL_REQUEST_SUMMARY_JSON_FIELDS},headRefOid,statusCheckRollup`,
        ],
      }).pipe(
        Effect.map((result) => result.stdout.trim()),
        Effect.flatMap((raw) =>
          decodeGitHubJson(
            raw,
            RawGitHubPullRequestWithChecksSchema,
            "getPullRequestWithChecks",
            "GitHub CLI returned invalid pull request JSON.",
          ),
        ),
        Effect.map((decoded) => ({
          summary: normalizePullRequestSummary(decoded),
          checks: normalizePullRequestChecks(decoded),
          headSha: decoded.headRefOid?.trim() || null,
        })),
      ),
    getPullRequestReviewComments: (input) =>
      Effect.gen(function* () {
        const comments: GitPullRequestComment[] = [];
        let after: string | null = null;
        let fetchedPages = 0;
        let truncated = false;

        do {
          fetchedPages += 1;
          const args = [
            "api",
            "graphql",
            "--hostname",
            input.host,
            "-f",
            `query=${PULL_REQUEST_REVIEW_THREADS_QUERY}`,
            "-F",
            `owner=${input.owner}`,
            "-F",
            `repo=${input.repo}`,
            "-F",
            `number=${input.number}`,
            "-F",
            `first=${PULL_REQUEST_REVIEW_THREAD_PAGE_SIZE}`,
            ...(after ? ["-F", `after=${after}`] : []),
          ];

          const raw = yield* execute({ cwd: input.cwd, args }).pipe(
            Effect.map((result) => result.stdout.trim()),
          );
          const decoded = yield* decodeGitHubJson(
            raw,
            RawReviewThreadsResponseSchema,
            "getPullRequestReviewComments",
            "GitHub CLI returned invalid review threads JSON.",
          );
          const errorDetail = getGraphQlErrorDetail(decoded);
          if (errorDetail) {
            return yield* Effect.fail(
              new GitHubCliError({
                operation: "getPullRequestReviewComments",
                detail: errorDetail,
              }),
            );
          }

          const remaining = PULL_REQUEST_REVIEW_COMMENT_LIMIT - comments.length;
          const pageComments = normalizePullRequestReviewComments(decoded);
          if (pageComments.length > remaining) {
            truncated = true;
          }
          comments.push(...pageComments.slice(0, Math.max(remaining, 0)));

          const pageInfo = getPullRequestReviewThreadsPageInfo(decoded);
          const canFetchNextPage =
            pageInfo.hasNextPage &&
            pageInfo.endCursor !== null &&
            comments.length < PULL_REQUEST_REVIEW_COMMENT_LIMIT &&
            fetchedPages < PULL_REQUEST_REVIEW_THREAD_PAGE_LIMIT;
          // hasNextPage alone marks truncation: a null endCursor still means threads remain,
          // we just cannot page to them.
          if (!canFetchNextPage && pageInfo.hasNextPage) {
            truncated = true;
          }
          after = canFetchNextPage ? pageInfo.endCursor : null;
        } while (after !== null);

        return { comments, truncated };
      }),
    searchWorkItems,
    getRepositoryCloneUrls: (input) =>
      validateRepository(input.repository, "getRepositoryCloneUrls").pipe(
        Effect.flatMap((repository) =>
          execute({
            cwd: input.cwd,
            args: [
              "repo",
              "view",
              // Preserve gh's current-host selection for existing fork/Enterprise flows.
              // The pull-request browser methods above intentionally pin github.com.
              repository,
              "--json",
              "nameWithOwner,url,sshUrl",
            ],
          }),
        ),
        Effect.map((result) => result.stdout.trim()),
        Effect.flatMap((raw) =>
          decodeGitHubJson(
            raw,
            RawGitHubRepositoryCloneUrlsSchema,
            "getRepositoryCloneUrls",
            "GitHub CLI returned invalid repository JSON.",
          ),
        ),
        Effect.map(normalizeRepositoryCloneUrls),
      ),
    createPullRequest: (input) =>
      execute({
        cwd: input.cwd,
        args: [
          "pr",
          "create",
          "--base",
          input.baseBranch,
          "--head",
          input.headSelector,
          "--title",
          input.title,
          "--body-file",
          input.bodyFile,
          ...(input.draft === true ? ["--draft"] : []),
        ],
      }).pipe(Effect.asVoid),
    getDefaultBranch: (input) =>
      execute({
        cwd: input.cwd,
        args: ["repo", "view", "--json", "defaultBranchRef", "--jq", ".defaultBranchRef.name"],
      }).pipe(
        Effect.map((value) => {
          const trimmed = value.stdout.trim();
          return trimmed.length > 0 ? trimmed : null;
        }),
      ),
    checkoutPullRequest: (input) =>
      execute({
        cwd: input.cwd,
        args: ["pr", "checkout", input.reference, ...(input.force ? ["--force"] : [])],
      }).pipe(Effect.asVoid),
  };

  // `listOpenPullRequests` stays uncached and ungated: it backs the create-PR flow, which must
  // observe the pull request it just created. `listPullRequests` only serves background lookups
  // (git status, thread metadata), so a cache miss waits for a read slot and honours the pause.
  return {
    ...service,
    withRead: readGate.withRead,
    listPullRequests: (input) =>
      pullRequestHeadListCache.get(
        [input.cwd, input.headSelector, input.limit ?? ""].join("\u0000"),
        readGate.withRead(service.listPullRequests(input)),
      ),
    getPullRequest: (input) =>
      Effect.gen(function* () {
        const key = [input.cwd, input.reference].join("\u0000");
        const lookup = pullRequestLookupCache.get(key, service.getPullRequest(input));
        if (!input.background) return yield* lookup;
        const cached = yield* pullRequestLookupCache.getCached(key);
        if (Option.isSome(cached)) return cached.value;
        // Admission belongs to this polling caller, not the shared remote computation.
        // A mutation may start or join the actual lookup without waiting for a read slot.
        return yield* readGate.withRead(lookup);
      }),
    runPullRequestAction: (input) =>
      service.runPullRequestAction(input).pipe(Effect.ensuring(invalidatePullRequestLookups)),
    createPullRequest: (input) =>
      service.createPullRequest(input).pipe(Effect.ensuring(invalidatePullRequestLookups)),
  } satisfies GitHubCliShape;
});

export const GitHubCliLive = Layer.effect(GitHubCli, makeGitHubCli);
