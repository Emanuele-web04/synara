import { Schema } from "effect";

import { ThreadId, TrimmedNonEmptyString } from "./baseSchemas";

export const SECRET_REQUEST_TOOL_NAME = "synara_request_secret";
export const SECRET_REQUESTED_ACTIVITY_KIND = "secret.requested";
export const SECRET_RESOLVED_ACTIVITY_KIND = "secret.resolved";

export const SECRET_VALUE_MAX_LENGTH = 16 * 1024;

export const SecretRequestStatus = Schema.Literals(["saved", "declined", "cancelled", "timed_out"]);
export type SecretRequestStatus = typeof SecretRequestStatus.Type;

export type SecretRequestedActivityPayload = {
  readonly requestId: string;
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
      type: Schema.Literal("save"),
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
