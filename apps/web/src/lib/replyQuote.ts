import { truncatePlainText } from "@synara/shared/markdownPlainText";

export const QUOTE_MAX = 4000;

/** A message that replies: the words it quotes and the user's own after them. */
export interface ReplyParts {
  readonly quote: string;
  readonly body: string;
}

export function quoteOf(words: string): string {
  return truncatePlainText(words.trim(), QUOTE_MAX);
}

export function withQuote(text: string, quote: string | null | undefined): string {
  if (!quote) return text;
  const quoted = quote
    .split("\n")
    .map((line) => (line.trim() ? `> ${line}` : ">"))
    .join("\n");
  return `${quoted}\n\n${text}`;
}

/** A message's text as the quote it starts with and the words after; null when it does not
 * start with a quote that words follow. */
export function splitReply(text: string): ReplyParts | null {
  const lines = text.split("\n");
  let n = 0;
  while (n < lines.length && lines[n]!.startsWith(">")) n += 1;
  if (n === 0 || n >= lines.length || lines[n]!.trim() !== "") return null;
  const body = lines
    .slice(n + 1)
    .join("\n")
    .trim();
  const quote = lines
    .slice(0, n)
    .map((line) => line.replace(/^> ?/, ""))
    .join("\n")
    .trim();
  return body && quote ? { quote, body } : null;
}

/** Blank lines empty, so a quote's `>` lines and the words they came from compare equal. */
function normal(text: string): string {
  return text
    .split("\n")
    .map((line) => (line.trim() ? line : ""))
    .join("\n")
    .trim();
}

/** Where the message a reply quotes is: the latest before `before` (`words` oldest first, each
 * message's own words) that the quote matches, whole or cut; -1 when none does. */
export function quotedMessageIndex(
  words: readonly string[],
  before: number,
  quote: string,
): number {
  const quoted = normal(quote);
  const cutAt = quoted.endsWith("…") ? quoted.slice(0, -1) : null;
  for (let index = Math.min(before, words.length) - 1; index >= 0; index -= 1) {
    const own = normal(words[index]!);
    if (own === quoted || normal(quoteOf(words[index]!)) === quoted) return index;
    if (cutAt !== null && own.startsWith(cutAt)) return index;
  }
  return -1;
}
