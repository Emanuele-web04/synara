// FILE: gitCommitRowText.ts
// Purpose: Pure text helpers for the history rows: the conventional-commit prefix and the
//          trailing pull-request number a subject is split into, and an author's initials.
// Layer: Git history UI helper
// Exports: splitCommitSubject, authorInitials, authorColorIndex

/** `type:` or `type(scope):`, optionally with a `!` breaking-change marker. */
const CONVENTIONAL_PREFIX = /^([a-z][\w-]*(?:\([^()\n]*\))?!?:)\s+(?=\S)/i;
/** GitHub's squash-merge suffix: ` (#1234)` at the very end of the subject. */
const TRAILING_PULL_REQUEST = /\s*\(#(\d+)\)$/;

export interface CommitSubjectParts {
  /** `fix(web):` without the trailing space, or null when the subject has none. */
  readonly prefix: string | null;
  /** The subject with the prefix and the pull-request suffix removed. */
  readonly text: string;
  /** The pull-request number from a trailing `(#1234)`, without the `#`. */
  readonly pullRequest: string | null;
}

/**
 * Splits a subject so the row can dim what repeats on every line (the conventional prefix
 * and the pull-request number) and keep the words that differ in full contrast. A subject
 * that is nothing but a prefix keeps it as text, so the row never renders empty.
 */
export function splitCommitSubject(subject: string): CommitSubjectParts {
  let text = subject.trim();
  let pullRequest: string | null = null;
  const pullRequestMatch = TRAILING_PULL_REQUEST.exec(text);
  if (pullRequestMatch && pullRequestMatch.index > 0) {
    pullRequest = pullRequestMatch[1]!;
    text = text.slice(0, pullRequestMatch.index);
  }
  const prefixMatch = CONVENTIONAL_PREFIX.exec(text);
  if (!prefixMatch) return { prefix: null, text, pullRequest };
  return { prefix: prefixMatch[1]!, text: text.slice(prefixMatch[0].length), pullRequest };
}

function firstLetter(word: string): string {
  return Array.from(word.replace(/^[^\p{L}\p{N}]+/u, ""))[0] ?? "";
}

/** Up to two initials: first and last word, or the first two letters of a single word. */
export function authorInitials(name: string): string {
  const words = name
    .trim()
    .split(/\s+/)
    .filter((word) => /\p{L}|\p{N}/u.test(word));
  if (words.length === 0) return "?";
  if (words.length === 1) {
    return Array.from(words[0]!.replace(/[^\p{L}\p{N}]/gu, ""))
      .slice(0, 2)
      .join("")
      .toUpperCase();
  }
  return `${firstLetter(words[0]!)}${firstLetter(words.at(-1)!)}`.toUpperCase();
}

/** Stable palette index for an author, so one person keeps one avatar colour everywhere. */
export function authorColorIndex(identity: string): number {
  let hash = 0;
  for (const character of identity.trim().toLowerCase()) {
    hash = (hash * 31 + character.codePointAt(0)!) | 0;
  }
  return Math.abs(hash);
}
