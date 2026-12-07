// FILE: botMentions.logic.ts
// Purpose: Turns the first plain-text mention of another bot in a bot's message into a link to
//          that bot's chat (`[Name](thread://id)`), so SynBot draws it as the bot's face and name
//          (HoloBot's inline mention). Code (fenced and inline), existing links and URLs are left
//          alone; names match whole words, longest first, case as written.
// Layer: SynBot logic
// Exports: linkBotMentions, BotMentionTarget

export interface BotMentionTarget {
  readonly name: string;
  readonly threadId: string;
}

/** Spans the rewrite must not touch: fenced code, inline code, markdown links and URLs. */
const PROTECTED =
  /```[\s\S]*?(?:```|$)|`[^`\n]*`|!?\[[^\]\n]*\]\([^)\n]*\)|<[^>\n]*>|https?:\/\/\S+/g;

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function escapeLabel(text: string): string {
  return text.replace(/[[\]\\]/g, "\\$&");
}

export function linkBotMentions(text: string, bots: ReadonlyArray<BotMentionTarget>): string {
  const targets = bots
    .filter((bot) => bot.name.trim().length > 1)
    .toSorted((left, right) => right.name.length - left.name.length);
  if (targets.length === 0 || text.length === 0) return text;

  // Split into editable plain runs and protected spans, kept in order.
  const parts: { readonly text: string; readonly plain: boolean }[] = [];
  let cursor = 0;
  for (const match of text.matchAll(PROTECTED)) {
    const start = match.index ?? 0;
    if (start > cursor) parts.push({ text: text.slice(cursor, start), plain: true });
    parts.push({ text: match[0], plain: false });
    cursor = start + match[0].length;
  }
  if (cursor < text.length) parts.push({ text: text.slice(cursor), plain: true });

  const linked = new Set<string>();
  const pattern = new RegExp(
    `(?<![\\p{L}\\p{N}_@/])(${targets.map((bot) => escapeRegExp(bot.name)).join("|")})(?![\\p{L}\\p{N}_])`,
    "gu",
  );
  const byName = new Map(targets.map((bot) => [bot.name, bot]));
  return parts
    .map((part) =>
      part.plain
        ? part.text.replace(pattern, (name: string) => {
            const bot = byName.get(name);
            if (!bot || linked.has(bot.threadId)) return name;
            linked.add(bot.threadId);
            return `[${escapeLabel(name)}](thread://${bot.threadId})`;
          })
        : part.text,
    )
    .join("");
}
