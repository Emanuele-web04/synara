import type {
  GitHubInboxListInput,
  GitHubInboxListResult,
  GitHubIssueCommentInput,
  GitHubIssueCommentResult,
  GitHubIssueDetail,
  GitHubIssueDetailInput,
  OrchestrationProject,
} from "@synara/contracts";
import { Schema, ServiceMap } from "effect";
import type { Effect } from "effect";

import type { GitHubCliShape } from "../../git/Services/GitHubCli";
import type { GitHubRepositoryInventory } from "../../pullRequests/repositoryResolution";

export class GitHubInboxRateLimitedError extends Schema.TaggedErrorClass<GitHubInboxRateLimitedError>()(
  "GitHubInboxRateLimitedError",
  {
    retryAt: Schema.String,
  },
) {
  override get message(): string {
    return "GitHub rate limit reached. Code review will refresh after the limit resets.";
  }
}

export interface GitHubInboxSharedReads {
  readonly resolveProjectRepositories: (
    project: OrchestrationProject,
  ) => Effect.Effect<GitHubRepositoryInventory, unknown>;
  readonly withGitHubRead: GitHubCliShape["withRead"];
  readonly invalidateRepository: (repository: string) => Effect.Effect<void>;
}

export interface GitHubInboxServiceShape extends GitHubInboxSharedReads {
  readonly list: (input: GitHubInboxListInput) => Effect.Effect<GitHubInboxListResult, unknown>;
  readonly issueDetail: (
    input: GitHubIssueDetailInput,
  ) => Effect.Effect<GitHubIssueDetail, unknown>;
  readonly issueComment: (
    input: GitHubIssueCommentInput,
  ) => Effect.Effect<GitHubIssueCommentResult, unknown>;
}

export class GitHubInboxService extends ServiceMap.Service<
  GitHubInboxService,
  GitHubInboxServiceShape
>()("synara/githubInbox/Services/GitHubInboxService") {}
