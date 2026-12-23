import type {
  PullRequestAutoFixGetInput,
  PullRequestAutoFixListResult,
  PullRequestAutoFixResult,
  PullRequestAutoFixSetInput,
} from "@synara/contracts";
import { Schema, ServiceMap } from "effect";
import type { Effect } from "effect";

export class PullRequestAutoFixError extends Schema.TaggedErrorClass<PullRequestAutoFixError>()(
  "PullRequestAutoFixError",
  { message: Schema.String },
) {}

export interface PullRequestAutoFixServiceShape {
  readonly get: (
    input: PullRequestAutoFixGetInput,
  ) => Effect.Effect<PullRequestAutoFixListResult, PullRequestAutoFixError>;
  readonly set: (
    input: PullRequestAutoFixSetInput,
  ) => Effect.Effect<PullRequestAutoFixResult, PullRequestAutoFixError>;
}

export class PullRequestAutoFixService extends ServiceMap.Service<
  PullRequestAutoFixService,
  PullRequestAutoFixServiceShape
>()("synara/pullRequestAutoFix/Services/PullRequestAutoFixService/PullRequestAutoFixService") {}
