import { SchemaIssue, Schema } from "effect";

import type { ProjectionRepositoryError } from "../persistence/Errors.ts";

// Admission and replay share the same refusal for target-only native reviews.
export const NATIVE_REVIEW_ATTACHMENTS_UNSUPPORTED =
  "Native code reviews do not support attachments. Send the files as a normal message.";

// A steer named the turn it meant to join and that turn is no longer the one running.
// Nothing was accepted; clients match this detail to send the message as a follow-up.
export const STEER_TARGET_TURN_NOT_RUNNING =
  "The turn this message was steering is no longer running.";

// The decider found nothing to change, e.g. a repeated idempotent command. Callers that
// treat such a repeat as success match this detail.
export const COMMAND_PRODUCED_NO_EVENTS = "Command produced no events.";

export const threadModelSelectionChangedDetail = (threadId: string): string =>
  `Thread '${threadId}' model selection changed before the conditional update.`;

// Obsolete provider output is an expected race with rollback. It must not
// produce a rejection receipt or poison the provider journal on replay.
export class OrchestrationTurnRemovedError extends Schema.TaggedErrorClass<OrchestrationTurnRemovedError>()(
  "OrchestrationTurnRemovedError",
  { threadId: Schema.String, turnId: Schema.String },
) {}

export class OrchestrationCommandInvariantError extends Schema.TaggedErrorClass<OrchestrationCommandInvariantError>()(
  "OrchestrationCommandInvariantError",
  {
    commandType: Schema.String,
    detail: Schema.String,
    cause: Schema.optional(Schema.Defect),
  },
) {
  override get message(): string {
    return `Orchestration command invariant failed (${this.commandType}): ${this.detail}`;
  }
}

export class OrchestrationCommandPreviouslyRejectedError extends Schema.TaggedErrorClass<OrchestrationCommandPreviouslyRejectedError>()(
  "OrchestrationCommandPreviouslyRejectedError",
  {
    commandId: Schema.String,
    detail: Schema.String,
    cause: Schema.optional(Schema.Defect),
  },
) {
  override get message(): string {
    return `Command previously rejected (${this.commandId}): ${this.detail}`;
  }
}

export class OrchestrationCommandIdentityCollisionError extends Schema.TaggedErrorClass<OrchestrationCommandIdentityCollisionError>()(
  "OrchestrationCommandIdentityCollisionError",
  {
    commandId: Schema.String,
    detail: Schema.String,
  },
) {
  override get message(): string {
    return `Command identity collision (${this.commandId}): ${this.detail}`;
  }
}

export class OrchestrationCommandTimeoutError extends Schema.TaggedErrorClass<OrchestrationCommandTimeoutError>()(
  "OrchestrationCommandTimeoutError",
  {
    commandId: Schema.String,
    commandType: Schema.String,
    timeoutMs: Schema.Number,
    cause: Schema.optional(Schema.Defect),
  },
) {
  override get message(): string {
    return `Orchestration command timed out (${this.commandType}, ${this.commandId}) after ${this.timeoutMs}ms`;
  }
}

export class OrchestrationCommandAdmissionError extends Schema.TaggedErrorClass<OrchestrationCommandAdmissionError>()(
  "OrchestrationCommandAdmissionError",
  {
    commandId: Schema.String,
    commandType: Schema.String,
    capacity: Schema.Number,
    reservedCapacity: Schema.Number,
    reason: Schema.Literals(["overloaded", "stopped"]),
  },
) {
  override get message(): string {
    return this.reason === "stopped"
      ? `Orchestration command admission is stopped (${this.commandType}, ${this.commandId})`
      : `Orchestration command queue is overloaded (${this.commandType}, ${this.commandId}); capacity ${this.capacity}, reserved ${this.reservedCapacity}`;
  }
}

export class OrchestrationCommandInternalError extends Schema.TaggedErrorClass<OrchestrationCommandInternalError>()(
  "OrchestrationCommandInternalError",
  {
    commandId: Schema.String,
    commandType: Schema.String,
    detail: Schema.String,
    cause: Schema.optional(Schema.Defect),
  },
) {
  override get message(): string {
    return `Orchestration command failed unexpectedly (${this.commandType}): ${this.detail}`;
  }
}

export class OrchestrationProjectorDecodeError extends Schema.TaggedErrorClass<OrchestrationProjectorDecodeError>()(
  "OrchestrationProjectorDecodeError",
  {
    eventType: Schema.String,
    issue: Schema.String,
    cause: Schema.optional(Schema.Defect),
  },
) {
  override get message(): string {
    return `Projector decode failed for ${this.eventType}: ${this.issue}`;
  }
}

// Recovery keeps delivery blocked while current-server ownership is unsettled.
export class ProviderDeliveryRecoveryError extends Schema.TaggedErrorClass<ProviderDeliveryRecoveryError>()(
  "ProviderDeliveryRecoveryError",
  { reason: Schema.Literals(["stop-required", "stop-unconfirmed"]) },
) {
  override get message(): string {
    return this.reason === "stop-required"
      ? "Stop this run, wait for it to finish stopping, then try Unblock thread again."
      : "The host has not confirmed that this run stopped. Retry Stop, then try Unblock thread again.";
  }
}

export type OrchestrationDispatchError =
  | ProjectionRepositoryError
  | OrchestrationTurnRemovedError
  | OrchestrationCommandAdmissionError
  | OrchestrationCommandInvariantError
  | OrchestrationCommandInternalError
  | OrchestrationCommandIdentityCollisionError
  | OrchestrationCommandPreviouslyRejectedError
  | OrchestrationCommandTimeoutError
  | OrchestrationProjectorDecodeError;

export function toProjectorDecodeError(eventType: string) {
  return (error: Schema.SchemaError): OrchestrationProjectorDecodeError =>
    new OrchestrationProjectorDecodeError({
      eventType,
      issue: SchemaIssue.makeFormatterDefault()(error.issue),
      cause: error,
    });
}
