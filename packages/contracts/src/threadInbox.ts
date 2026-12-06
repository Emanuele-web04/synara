import { Schema } from "effect";

import { IsoDateTime } from "./baseSchemas";

// A thread's place in the Inbox/Decisions surface. The server derives this from durable
// thread state (pending approvals and questions, actionable plans, turn and session state,
// linked pull requests) and ships it on the shell snapshot, so every client groups threads
// the same way instead of re-reading status text.

export const THREAD_INBOX_REASONS = [
  /** A pending approval the user must answer before the turn continues. */
  "approval",
  /** A pending question from the agent (`asyncUserInput`). */
  "question",
  /** A proposed plan waiting for the user's go-ahead. */
  "plan",
  /** The last turn failed; nothing runs until the user acts. */
  "failed",
  /** The last turn finished successfully. */
  "completed",
  /** The last turn finished and left an open pull request. */
  "pull-request",
  /** Work is running, including outstanding background tasks. */
  "running",
  /** No turn is running and nothing waits on the user. */
  "idle",
] as const;
export const ThreadInboxReason = Schema.Literals(THREAD_INBOX_REASONS);
export type ThreadInboxReason = typeof ThreadInboxReason.Type;

export const THREAD_INBOX_ACTIONS = [
  /** Answer a pending approval in place. */
  "approve",
  /** Open the thread and focus its composer (questions). */
  "reply",
  /** Open the thread. */
  "open",
  /** Nothing to do: watch or leave it. */
  "none",
] as const;
export const ThreadInboxAction = Schema.Literals(THREAD_INBOX_ACTIONS);
export type ThreadInboxAction = typeof ThreadInboxAction.Type;

/**
 * Server-derived inbox state for one thread. `since` is the instant the thread entered this
 * state (turn completion, escalation, or last activity), which lets a client decide whether a
 * completion happened after the user last visited the thread.
 */
export const ThreadInboxState = Schema.Struct({
  reason: ThreadInboxReason,
  action: ThreadInboxAction,
  since: IsoDateTime,
});
export type ThreadInboxState = typeof ThreadInboxState.Type;
