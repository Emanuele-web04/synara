// FILE: inboxUpdate.ts
// Purpose: The update an agent posts for the user's Inbox with `synara_inbox_update`: one
//          outcome-first title, what kind of update it is, a short summary, optional component
//          blocks (the same ones `synara_show_visual` draws, so they are interactive), images,
//          videos, files and links, and up to four one-click replies. The server records it as
//          an `inbox.update` activity on the agent's thread; the Inbox draws it as the card.
// Layer: Cross-process contract (validated by the gateway tool, decoded by the web feed)
// Exports: InboxUpdate, InboxUpdateKind, InboxUpdateAttachment, InboxUpdateAction, names, limits

import { Schema } from "effect";

import { InlineVisualBlock } from "./inlineVisualSpec";

export const INBOX_UPDATE_TOOL_NAME = "synara_inbox_update";
export const INBOX_UPDATE_ACTIVITY_KIND = "inbox.update";

/** JSON size limit: an update carries data and references, not files. */
export const INBOX_UPDATE_MAX_BYTES = 32 * 1024;
export const INBOX_UPDATE_MAX_BLOCKS = 8;
export const INBOX_UPDATE_MAX_ATTACHMENTS = 8;
export const INBOX_UPDATE_MAX_ACTIONS = 4;

const Text = (maxLength: number) =>
  Schema.Trim.check(Schema.isNonEmpty()).check(Schema.isMaxLength(maxLength));
const OptionalText = (maxLength: number) => Schema.optional(Text(maxLength));
const List = <S extends Schema.Top>(item: S, max: number) =>
  Schema.Array(item).check(Schema.isMinLength(1)).check(Schema.isMaxLength(max));

/**
 * What the update asks of the user. `decision`: they choose (give actions). `review`: finished
 * work to look at. `blocked`: the agent cannot go on without them. `fyi`: nothing to do.
 */
export const InboxUpdateKind = Schema.Literals(["decision", "review", "blocked", "fyi"]);
export type InboxUpdateKind = typeof InboxUpdateKind.Type;

/** A path or URL on one line, without the brackets a Markdown link destination would need. */
const AttachmentSource = Text(2048).check(Schema.isPattern(/^[^\n\r<>]+$/));

export const InboxUpdateAttachment = Schema.Struct({
  /** An absolute path on the agent's computer, or an http(s) URL. Images and videos show inline. */
  source: AttachmentSource,
  label: OptionalText(120),
  caption: OptionalText(300),
});
export type InboxUpdateAttachment = typeof InboxUpdateAttachment.Type;

export const InboxUpdateAction = Schema.Struct({
  label: Text(40),
  /** Sent as the user's next message in the thread when they pick this action. */
  message: Text(2000),
  /** The recommended action; at most one is drawn as primary. */
  primary: Schema.optional(Schema.Boolean),
});
export type InboxUpdateAction = typeof InboxUpdateAction.Type;

export const InboxUpdate = Schema.Struct({
  /** The outcome or the question, in a few words. */
  title: Text(120),
  kind: InboxUpdateKind,
  /** Markdown: one to three short sentences, with links and inline code. */
  summary: OptionalText(2_000),
  blocks: Schema.optional(List(InlineVisualBlock, INBOX_UPDATE_MAX_BLOCKS)),
  attachments: Schema.optional(List(InboxUpdateAttachment, INBOX_UPDATE_MAX_ATTACHMENTS)),
  actions: Schema.optional(List(InboxUpdateAction, INBOX_UPDATE_MAX_ACTIONS)),
});
export type InboxUpdate = typeof InboxUpdate.Type;
