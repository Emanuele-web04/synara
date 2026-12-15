// FILE: mateMentions.logic.ts
// Purpose: Turns the first plain-text mention of another mate in a mate's message into a link to
//          that mate's chat (`[Name](thread://id)`), so SynMate draws it as the mate's face and name
//          (HoloBot's inline mention). Code (fenced and inline), existing links and URLs are left
//          alone; names match whole words, longest first, case as written.
// Layer: SynMate logic
// Exports: linkMateMentions, MateMentionTarget

import type { Mate, ProviderMentionReference } from "@synara/contracts";
import { mateIdFromMentionPath } from "@synara/shared/threadMentions";
import {
  createComposerMentionTokenRegex,
  extractComposerMentionPath,
  findMateMentionReferenceForToken,
} from "~/lib/composerMentions";

export function linkAuthoredMateMentions(
  text: string,
  mentions: ReadonlyArray<ProviderMentionReference>,
  mates: ReadonlyArray<Pick<Mate, "id" | "name" | "threadId">>,
): string {
  if (mentions.length === 0 || !text.includes("@")) return text;
  const byId = new Map(mates.map((mate) => [mate.id as string, mate]));
  return mapUnprotectedText(text, (part) =>
    part.replace(
      createComposerMentionTokenRegex({ includeTrailingTokenAtEnd: true }),
      (...match) => {
        const mention = findMateMentionReferenceForToken(
          extractComposerMentionPath(match),
          mentions,
        );
        if (!mention) return match[0];
        const mateId = mateIdFromMentionPath(mention.path);
        const mate = mateId === null ? undefined : byId.get(mateId);
        return mate
          ? `${match[1]}[@${escapeLabel(mate.name)}](thread://${mate.threadId})`
          : match[0];
      },
    ),
  );
}

export interface MateMentionTarget {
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

function mapUnprotectedText(text: string, transform: (part: string) => string): string {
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

  return parts.map((part) => (part.plain ? transform(part.text) : part.text)).join("");
}

export function linkMateMentions(text: string, mates: ReadonlyArray<MateMentionTarget>): string {
  const targets = mates
    .filter((mate) => mate.name.trim().length > 1)
    .toSorted((left, right) => right.name.length - left.name.length);
  if (targets.length === 0 || text.length === 0) return text;

  const linked = new Set<string>();
  const pattern = new RegExp(
    `(?<![\\p{L}\\p{N}_@/])(${targets.map((mate) => escapeRegExp(mate.name)).join("|")})(?![\\p{L}\\p{N}_])`,
    "gu",
  );
  const byName = new Map(targets.map((mate) => [mate.name, mate]));
  return mapUnprotectedText(text, (part) =>
    part.replace(pattern, (name: string) => {
      const mate = byName.get(name);
      if (!mate || linked.has(mate.threadId)) return name;
      linked.add(mate.threadId);
      return `[${escapeLabel(name)}](thread://${mate.threadId})`;
    }),
  );
}
