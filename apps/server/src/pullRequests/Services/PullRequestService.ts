import type {
  PullRequestActionInput,
  PullRequestActionResult,
  PullRequestCommentInput,
  PullRequestDetail,
  PullRequestEditTitleInput,
  PullRequestDetailInput,
  PullRequestDiffResult,
  PullRequestSetPinnedInput,
  PullRequestSetPinnedResult,
} from "@synara/contracts";
import { ServiceMap } from "effect";
import type { Effect } from "effect";

/** Pull request detail, diff, actions, comments, title edits, and pins. Listing lives in the
 *  GitHub inbox. */
export interface PullRequestServiceShape {
  readonly detail: (input: PullRequestDetailInput) => Effect.Effect<PullRequestDetail, unknown>;
  readonly diff: (input: PullRequestDetailInput) => Effect.Effect<PullRequestDiffResult, unknown>;
  readonly action: (
    input: PullRequestActionInput,
  ) => Effect.Effect<PullRequestActionResult, unknown>;
  readonly comment: (
    input: PullRequestCommentInput,
  ) => Effect.Effect<PullRequestActionResult, unknown>;
  readonly editTitle: (
    input: PullRequestEditTitleInput,
  ) => Effect.Effect<PullRequestActionResult, unknown>;
  /** Brings the pull request's branch up to date with its base. */
  readonly updateBranch: (input: PullRequestDetailInput) => Effect.Effect<void, unknown>;
  /** Pins pull requests and issues alike; see the note in `githubInbox.ts`. */
  readonly setPinned: (
    input: PullRequestSetPinnedInput,
  ) => Effect.Effect<PullRequestSetPinnedResult, unknown>;
}

export class PullRequestService extends ServiceMap.Service<
  PullRequestService,
  PullRequestServiceShape
>()("synara/pullRequests/Services/PullRequestService/PullRequestService") {}
