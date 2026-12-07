// FILE: chatRecaps.ts
// Purpose: Wire contracts for Inbox chat recaps (Beta): the short AI recap the server writes when
//          a chat's turn ends, the `inbox.recaps.*` RPCs that list and mark them read, and their
//          event stream.
// Layer: Contracts (schemas only, no runtime orchestration)
// Notes: One recap per chat; the next turn's recap replaces it and makes it unread again.

import { Schema } from "effect";

import {
  IsoDateTime,
  NonNegativeInt,
  PositiveInt,
  ProjectId,
  ThreadId,
  TrimmedNonEmptyString,
  TurnId,
} from "./baseSchemas";

/** The server's own recap text is clipped well below this (sanitizeThreadRecap, 240). */
export const CHAT_RECAP_MAX_LENGTH = 400;
export const CHAT_RECAPS_PAGE_DEFAULT = 50;
export const CHAT_RECAPS_PAGE_MAX = 100;
export const CHAT_RECAPS_MARK_READ_MAX = 200;

/** How the turn the recap covers ended. */
export const ChatRecapOutcome = Schema.Literals(["completed", "failed", "interrupted"]);
export type ChatRecapOutcome = typeof ChatRecapOutcome.Type;

export const ChatRecap = Schema.Struct({
  threadId: ThreadId,
  projectId: ProjectId,
  turnId: Schema.NullOr(TurnId),
  outcome: ChatRecapOutcome,
  recap: TrimmedNonEmptyString.check(Schema.isMaxLength(CHAT_RECAP_MAX_LENGTH)),
  /** The chat waited on the user when the turn ended (approval, question, plan to approve). */
  needsYou: Schema.Boolean,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
  /** Null until the user reads it; a newer recap of the same chat clears it again. */
  readAt: Schema.NullOr(IsoDateTime),
});
export type ChatRecap = typeof ChatRecap.Type;

/** Where a page ends: the last recap's `updatedAt` and `threadId` (newest first). */
export const ChatRecapsCursor = Schema.Struct({
  updatedAt: IsoDateTime,
  threadId: ThreadId,
});
export type ChatRecapsCursor = typeof ChatRecapsCursor.Type;

export const ChatRecapsListInput = Schema.Struct({
  before: Schema.optional(ChatRecapsCursor),
  limit: Schema.optional(PositiveInt.check(Schema.isLessThanOrEqualTo(CHAT_RECAPS_PAGE_MAX))),
});
export type ChatRecapsListInput = typeof ChatRecapsListInput.Type;

export const ChatRecapsListResult = Schema.Struct({
  recaps: Schema.Array(ChatRecap),
  nextCursor: Schema.NullOr(ChatRecapsCursor),
  unreadCount: NonNegativeInt,
});
export type ChatRecapsListResult = typeof ChatRecapsListResult.Type;

export const ChatRecapsMarkReadInput = Schema.Struct({
  threadIds: Schema.Array(ThreadId).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(CHAT_RECAPS_MARK_READ_MAX),
  ),
});
export type ChatRecapsMarkReadInput = typeof ChatRecapsMarkReadInput.Type;

export const ChatRecapsMarkAllReadInput = Schema.Struct({});
export type ChatRecapsMarkAllReadInput = typeof ChatRecapsMarkAllReadInput.Type;

export const ChatRecapsMarkReadResult = Schema.Struct({
  threadIds: Schema.Array(ThreadId),
  readAt: IsoDateTime,
  unreadCount: NonNegativeInt,
});
export type ChatRecapsMarkReadResult = typeof ChatRecapsMarkReadResult.Type;

export const ChatRecapsSubscribeInput = Schema.Struct({});
export type ChatRecapsSubscribeInput = typeof ChatRecapsSubscribeInput.Type;

/** `snapshot` carries the first page; later pages come from `inbox.recaps.list`. */
export const ChatRecapStreamEvent = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("snapshot"),
    recaps: Schema.Array(ChatRecap),
    nextCursor: Schema.NullOr(ChatRecapsCursor),
    unreadCount: NonNegativeInt,
  }),
  Schema.Struct({
    type: Schema.Literal("recap-upserted"),
    recap: ChatRecap,
    unreadCount: NonNegativeInt,
  }),
  Schema.Struct({
    type: Schema.Literal("recaps-read"),
    threadIds: Schema.Array(ThreadId),
    readAt: IsoDateTime,
    unreadCount: NonNegativeInt,
  }),
  Schema.Struct({
    type: Schema.Literal("recap-removed"),
    threadId: ThreadId,
    unreadCount: NonNegativeInt,
  }),
]);
export type ChatRecapStreamEvent = typeof ChatRecapStreamEvent.Type;
