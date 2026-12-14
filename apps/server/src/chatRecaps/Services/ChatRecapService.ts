// FILE: ChatRecapService.ts (service)
// Purpose: Inbox chat recaps (Beta): one short AI recap per finished turn (a message in the Inbox
//          chat), read and marked read there, with a live event stream.
// Layer: Server domain service
// See: packages/contracts/src/chatRecaps.ts

import type {
  ChatRecapStreamEvent,
  ChatRecapsListInput,
  ChatRecapsListResult,
  ChatRecapsMarkReadInput,
  ChatRecapsMarkReadResult,
  ThreadId,
  TurnId,
} from "@synara/contracts";
import { Effect, Schema, ServiceMap, Stream } from "effect";

export class ChatRecapServiceError extends Schema.TaggedErrorClass<ChatRecapServiceError>()(
  "ChatRecapServiceError",
  {
    message: Schema.String,
    code: Schema.Literals([
      "unavailable",
      "subscription-required",
      "sign-in-required",
      "billing-pending",
      "billing-unavailable",
      "storage",
    ]),
    cause: Schema.optional(Schema.Defect),
  },
) {}

export const CHAT_RECAPS_UNAVAILABLE_MESSAGE = "Chat recaps are not available on this host.";
export const CHAT_RECAPS_SUBSCRIPTION_REQUIRED_MESSAGE =
  "Chat recaps require an active Synara Alto (Pro) subscription.";

export interface ChatRecapServiceShape {
  readonly list: (
    input: ChatRecapsListInput,
  ) => Effect.Effect<ChatRecapsListResult, ChatRecapServiceError>;
  readonly markRead: (
    input: ChatRecapsMarkReadInput,
  ) => Effect.Effect<ChatRecapsMarkReadResult, ChatRecapServiceError>;
  readonly markAllRead: () => Effect.Effect<ChatRecapsMarkReadResult, ChatRecapServiceError>;
  /** A snapshot of the first page, then every change. */
  readonly streamEvents: () => Stream.Stream<ChatRecapStreamEvent, ChatRecapServiceError>;
  /**
   * A turn of `threadId` ended (or its diff landed): (re)arms the chat's recap, written once the
   * chat has been quiet for a few seconds. `changedFiles` are the paths turn `turnId`'s diff
   * touched, when known; they count only for the recap of that turn.
   */
  readonly noteTurnEnded: (input: {
    readonly threadId: ThreadId;
    readonly changedFiles?: { readonly turnId: TurnId; readonly paths: ReadonlyArray<string> };
  }) => Effect.Effect<void>;
  /** The chat is gone (deleted or archived): its recap leaves the Inbox. */
  readonly removeThread: (threadId: ThreadId) => Effect.Effect<void>;
}

export class ChatRecapService extends ServiceMap.Service<ChatRecapService, ChatRecapServiceShape>()(
  "synara/chatRecaps/Services/ChatRecapService",
) {}
