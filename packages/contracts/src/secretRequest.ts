import { Schema } from "effect";

import { ThreadId, TrimmedNonEmptyString } from "./baseSchemas";

export const SecretCheckTarget = Schema.Literals(["openai", "anthropic", "github"]);
export type SecretCheckTarget = typeof SecretCheckTarget.Type;

// The card and the server must agree on exactly where the key may go.
export const SECRET_CHECK_TARGETS = {
  openai: { name: "OpenAI", url: "https://api.openai.com/v1/models" },
  anthropic: { name: "Anthropic", url: "https://api.anthropic.com/v1/models" },
  github: { name: "GitHub", url: "https://api.github.com/user" },
} as const satisfies Record<SecretCheckTarget, { name: string; url: string }>;

export const SECRET_REQUEST_TOOL_NAME = "synara_request_secret";
export const SECRET_REQUESTED_ACTIVITY_KIND = "secret.requested";
export const SECRET_RESOLVED_ACTIVITY_KIND = "secret.resolved";

export const SECRET_REQUEST_LABEL_MAX_LENGTH = 80;
export const SECRET_REQUEST_REASON_MAX_LENGTH = 320;
export const SECRET_VALUE_MAX_LENGTH = 16 * 1024;

export const SecretRequestStatus = Schema.Literals(["saved", "declined", "cancelled", "timed_out"]);
export type SecretRequestStatus = typeof SecretRequestStatus.Type;

export type SecretRequestedActivityPayload = {
  readonly requestId: string;
  readonly delivery?: "temporary_file" | "secretRef";
  readonly target?: SecretCheckTarget;
  readonly label: string;
  readonly reason: string;
  readonly url?: string;
  readonly placeholder?: string;
};

export type SecretResolvedActivityPayload = {
  readonly requestId: string;
  readonly status: SecretRequestStatus;
};

export const SecretRequestAnswerStruct = Schema.Struct({
  threadId: ThreadId,
  requestId: TrimmedNonEmptyString,
  answer: Schema.Union([
    Schema.Struct({
      type: Schema.Literals(["save", "share24h", "authorize"]),
      secret: Schema.String.check(
        Schema.isMinLength(1),
        Schema.isMaxLength(SECRET_VALUE_MAX_LENGTH),
      ),
    }),
    Schema.Struct({ type: Schema.Literal("decline") }),
  ]),
});
export const SecretRequestAnswerInput = Schema.redact(SecretRequestAnswerStruct);
export type SecretRequestAnswerInput = typeof SecretRequestAnswerInput.Type;
