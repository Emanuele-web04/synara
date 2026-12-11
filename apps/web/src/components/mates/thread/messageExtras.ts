// FILE: messageExtras.ts
// Purpose: What a mate chat draws around its messages beyond their words, from the rows alone:
//          a user's reply (its quote, who wrote the quoted message and where it is; replyQuote.ts)
//          and the mate's reactions, HoloBot's "react instead of answering": a reply of one to three
//          emoji alone is drawn on the user's message before it instead of as a bubble.
// Layer: SynMate thread logic
// Exports: loneEmoji, messageExtras, MessageExtras, ReplyView

import { quotedMessageIndex, splitReply } from "~/lib/replyQuote";
import type { MateThreadRow } from "~/mates/mateThread.logic";

/** One to three emoji and nothing else (spaces aside). */
const LONE_EMOJI =
  /^(?:\p{Extended_Pictographic}(?:️|\p{Emoji_Modifier}|‍\p{Extended_Pictographic}️?)*\s*){1,3}$/u;

/** The emoji a reply is made of, or null when it says anything else. */
export function loneEmoji(text: string): readonly string[] | null {
  const trimmed = text.trim();
  if (!trimmed || !LONE_EMOJI.test(trimmed)) return null;
  const segments = [...new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(trimmed)];
  return segments.map((part) => part.segment).filter((part) => part.trim());
}

/** A user message that replies: the quote, who wrote the quoted message (null: not found) and
 * its id, and the user's own words. */
export interface ReplyView {
  readonly quote: string;
  readonly body: string;
  readonly fromUser: boolean | null;
  readonly targetId: string | null;
}

export interface MessageExtras {
  /** User messages that reply, by message id. */
  readonly replies: ReadonlyMap<string, ReplyView>;
  /** The mate's emoji on the user's messages, by message id. */
  readonly mateReactions: ReadonlyMap<string, readonly string[]>;
  /** The mate's emoji-only replies, drawn as reactions instead of rows (their row keys). */
  readonly reactionRowKeys: ReadonlySet<string>;
}

type MessageRow = Extract<MateThreadRow, { kind: "message" }>;

export function messageExtras(rows: readonly MateThreadRow[]): MessageExtras {
  const messages = rows.filter((row): row is MessageRow => row.kind === "message");
  const words = messages.map((row) =>
    row.message.role === "user"
      ? (splitReply(row.message.text)?.body ?? row.message.text)
      : row.message.text,
  );
  const replies = new Map<string, ReplyView>();
  const mateReactions = new Map<string, string[]>();
  const reactionRowKeys = new Set<string>();
  let lastUser: string | null = null;
  messages.forEach((row, index) => {
    const { message } = row;
    if (message.role === "user") {
      lastUser = message.id;
      const parts = splitReply(message.text);
      if (!parts) return;
      const target = quotedMessageIndex(words, index, parts.quote);
      const quoted = target >= 0 ? messages[target]!.message : null;
      replies.set(message.id, {
        quote: parts.quote,
        body: parts.body,
        fromUser: quoted ? quoted.role === "user" : null,
        targetId: quoted?.id ?? null,
      });
      return;
    }
    if (message.streaming || lastUser === null) return;
    const emoji = loneEmoji(message.text);
    if (!emoji) return;
    mateReactions.set(lastUser, [...(mateReactions.get(lastUser) ?? []), ...emoji]);
    reactionRowKeys.add(row.key);
  });
  return { replies, mateReactions, reactionRowKeys };
}
