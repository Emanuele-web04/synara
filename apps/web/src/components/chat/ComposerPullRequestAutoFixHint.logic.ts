import type { PullRequestAutoFixState } from "@synara/contracts";

export const PULL_REQUEST_AUTO_FIX_HINT_MESSAGE = "Want to turn on auto-fix for this PR?";
export const PULL_REQUEST_AUTO_FIX_HINT_ACTION_LABEL = "Turn on";

export interface PullRequestAutoFixHintInput {
  readonly featureOn: boolean;
  readonly isServerThread: boolean;
  readonly pullRequestState: "open" | "closed" | "merged" | null;
  readonly dismissed: boolean;
  readonly isWorking: boolean;
  readonly autoFixState: PullRequestAutoFixState | null | undefined;
}

export function shouldShowPullRequestAutoFixHint(input: PullRequestAutoFixHintInput): boolean {
  return (
    input.featureOn &&
    input.isServerThread &&
    input.pullRequestState === "open" &&
    !input.dismissed &&
    !input.isWorking &&
    input.autoFixState === null
  );
}
