// FILE: memoryCapture.ts
// Purpose: Automatic memory capture for mates: what the user states in a mate's chat
//          (conventions, preferences, facts about the project or the user) is saved to the mate's
//          memory in the background, with no tool call from the mate. Decides when a chat is due
//          for a review (quiet for 2 minutes with a preference or 3 messages, or 6 at once), which
//          messages one review covers, and which of the model's candidates are kept: only notes
//          that quote the user's own words, are new to the memory index and are not secrets.
// Layer: Pure domain logic (no I/O)
// Exports: planMemoryCapture, pendingCaptureMessages, acceptCapturedNotes, captureNoteBody,
//          MEMORY_CAPTURE_* limits, CaptureMessage, MemoryCaptureCursor, CapturedNote

import {
  MEMORY_NOTES_EXTRACTION_MAX,
  memoryNotesMessagesInPrompt,
} from "../git/textGenerationShared.ts";
import { memoryNotesOverlap, normalizeMemoryNote } from "../projectAgent/memoryNotes.ts";

/** A review waits until the chat has been quiet this long... */
export const MEMORY_CAPTURE_QUIET_MS = 2 * 60_000;
/** ...and has at least this many new user messages, */
export const MEMORY_CAPTURE_MIN_MESSAGES = 3;
/** or runs right away once this many piled up. */
export const MEMORY_CAPTURE_EAGER_MESSAGES = 6;
/**
 * Messages one review reads at most, oldest first, fewer when long ones fill the prompt; the rest
 * wait for the next review.
 */
export const MEMORY_CAPTURE_BATCH_MAX = 12;
/** With no cursor yet (a new mate, or one from before capture), older messages are left alone. */
export const MEMORY_CAPTURE_LOOKBACK_MS = 24 * 60 * 60_000;
/** After a failed review the mate waits this long before the next try. */
export const MEMORY_CAPTURE_RETRY_MS = 10 * 60_000;

const TITLE_MAX = 60;
const NOTE_MAX = 400;
const QUOTE_MAX = 300;
/** A quote shorter than this ("yes", "ok") proves nothing about a note. */
const QUOTE_MIN = 8;

/** A message the user wrote in the mate's chat. */
export interface CaptureMessage {
  readonly id: string;
  readonly text: string;
  readonly createdAt: string;
}

/** The last message a review covered; messages after it are new. */
export interface MemoryCaptureCursor {
  readonly messageId: string;
  readonly createdAt: string;
}

/** A note to save through the Hub's remember path. */
export interface CapturedNote {
  readonly title: string;
  /** The note body: the statement, then the user's own words. */
  readonly note: string;
  readonly quote: string;
}

const time = (iso: string) => Date.parse(iso) || 0;

/** Chat order: by creation time, then by id so equal times stay stable. */
const compareMessages = (
  left: { readonly createdAt: string; readonly id: string },
  right: { readonly createdAt: string; readonly id: string },
) =>
  left.createdAt === right.createdAt
    ? left.id.localeCompare(right.id)
    : time(left.createdAt) - time(right.createdAt) || left.createdAt.localeCompare(right.createdAt);

/**
 * The user's messages no review has covered yet, oldest first: those after the cursor, or with no
 * cursor, those of the last MEMORY_CAPTURE_LOOKBACK_MS.
 */
export function pendingCaptureMessages(input: {
  readonly messages: readonly CaptureMessage[];
  readonly cursor: MemoryCaptureCursor | null;
  readonly nowMs: number;
}): CaptureMessage[] {
  const { cursor } = input;
  const after = cursor ? { id: cursor.messageId, createdAt: cursor.createdAt } : null;
  return input.messages
    .filter((message) => message.text.trim().length > 0)
    .filter((message) =>
      after
        ? compareMessages(message, after) > 0
        : input.nowMs - time(message.createdAt) <= MEMORY_CAPTURE_LOOKBACK_MS,
    )
    .toSorted(compareMessages);
}

export type MemoryCapturePlan =
  | { readonly kind: "wait" }
  | {
      readonly kind: "review";
      /** The messages this review reads, oldest first. */
      readonly batch: readonly CaptureMessage[];
      /** Where the cursor moves once the review is done. */
      readonly cursor: MemoryCaptureCursor;
    };

// Only accelerates the normal quote-checked review. Other languages and implicit
// preferences still use the full batch. A cue never grants permission to save a note.
const PREFERENCE_CUE =
  /^(?:please |per favore )?(?:remember (?:that |for )|i (?:always )?prefer |from now on[, ]|ricorda(?:ti)? (?:che |per |di |la mia )|preferisco |da ora in poi[, ])/iu;

/**
 * Whether the chat is due for a review now: MEMORY_CAPTURE_EAGER_MESSAGES new messages, or
 * MEMORY_CAPTURE_MIN_MESSAGES once the chat has been quiet (no turn running, nothing new) for
 * MEMORY_CAPTURE_QUIET_MS.
 */
export function planMemoryCapture(input: {
  readonly pending: readonly CaptureMessage[];
  /** The newest message or turn activity in the chat, any role. */
  readonly lastActivityMs: number;
  readonly turnRunning: boolean;
  readonly nowMs: number;
}): MemoryCapturePlan {
  const count = input.pending.length;
  const quiet = !input.turnRunning && input.nowMs - input.lastActivityMs >= MEMORY_CAPTURE_QUIET_MS;
  const dueAfterQuiet =
    quiet &&
    (count >= MEMORY_CAPTURE_MIN_MESSAGES ||
      input.pending.some(
        ({ text }) => PREFERENCE_CUE.test(text.trimStart()) && canReviewForMemory(text),
      ));
  if (count < MEMORY_CAPTURE_EAGER_MESSAGES && !dueAfterQuiet) {
    return { kind: "wait" };
  }
  const capped = input.pending.slice(0, MEMORY_CAPTURE_BATCH_MAX);
  // Only what the model is shown counts as reviewed, so the cursor never passes a message the
  // prompt left out.
  const batch = capped.slice(0, memoryNotesMessagesInPrompt(capped.map((entry) => entry.text)));
  const last = batch.at(-1)!;
  return { kind: "review", batch, cursor: { messageId: last.id, createdAt: last.createdAt } };
}

/** Text as one line: control characters and runs of spaces become one space. */
const oneLine = (text: string) =>
  text
    // eslint-disable-next-line no-control-regex -- stripping control characters is the point
    .replace(/[\x00-\x1F\x7F-\x9F]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();

const clip = (text: string, max: number) =>
  text.length <= max ? text : `${text.slice(0, max - 1).trimEnd()}…`;

/** How a quote is compared with the messages: case, curly quotes and spacing never matter. */
const comparable = (text: string) =>
  text
    .toLowerCase()
    .replace(/[‘’`´]/g, "'")
    .replace(/[“”«»]/g, '"')
    .replace(/\s+/g, " ")
    .replace(/^["'\s]+|["'\s.]+$/g, "")
    .trim();

/** Strings that look like a credential: provider key prefixes or long unbroken tokens. */
const SECRET_PATTERN =
  /\b(?:sk-[a-z0-9_-]{8,}|gh[pousr]_[a-z0-9]{8,}|xox[a-z]-[a-z0-9-]{8,}|AKIA[0-9A-Z]{12,})|[A-Za-z0-9]{32,}|password\s*[:=]|api[_ -]?key\s*[:=]|secret\s*[:=]|token\s*[:=]/i;

/** Keep the same credential screen on both sides of background extraction. */
export const canReviewForMemory = (text: string) => !SECRET_PATTERN.test(text);

/** The saved note: the statement, then the user's own words it rests on. */
export const captureNoteBody = (note: string, quote: string) =>
  `${note}\n\nIn the user's words: "${quote}"`;

/** The `title — summary` text of each entry in a MEMORY.md index, normalized for comparison. */
function indexedNotes(memoryIndex: string): string[] {
  const notes: string[] = [];
  for (const raw of memoryIndex.split("\n")) {
    const line = raw.trim();
    if (!line.startsWith("- ")) continue;
    const entry = /^- \[(.*)\]\([^)]*\)(?: — (.*))?$/u.exec(line);
    const text = entry ? (entry[2] ?? entry[1] ?? "") : line.slice(2);
    const normalized = normalizeMemoryNote(text);
    if (normalized) notes.push(normalized);
  }
  return notes;
}

/**
 * The model's candidates that may be saved, at most MEMORY_NOTES_EXTRACTION_MAX: each must quote
 * one of the reviewed messages word for word, carry no credential, and say something the memory
 * index and the other candidates do not already say. Saving only adds notes; nothing the user
 * wrote is ever edited or removed.
 */
export function acceptCapturedNotes(input: {
  readonly candidates: ReadonlyArray<{
    readonly title?: unknown;
    readonly note?: unknown;
    readonly quote?: unknown;
  }>;
  readonly messages: readonly CaptureMessage[];
  readonly memoryIndex: string;
}): CapturedNote[] {
  const messages = input.messages.map((message) => comparable(message.text));
  const known = indexedNotes(input.memoryIndex);
  const accepted: CapturedNote[] = [];
  const seenQuotes = new Set<string>();
  for (const candidate of input.candidates) {
    if (accepted.length >= MEMORY_NOTES_EXTRACTION_MAX) break;
    if (typeof candidate.note !== "string" || typeof candidate.quote !== "string") continue;
    const note = clip(oneLine(candidate.note), NOTE_MAX);
    const quote = oneLine(candidate.quote);
    const quoteKey = comparable(quote);
    if (!note || quoteKey.length < QUOTE_MIN || quote.length > QUOTE_MAX) continue;
    // The user's own words, or nothing: a paraphrase is the model talking.
    if (!messages.some((message) => message.includes(quoteKey))) continue;
    const title =
      typeof candidate.title === "string" ? clip(oneLine(candidate.title), TITLE_MAX) : "";
    // The title becomes the note's heading and its MEMORY.md line, so it is checked too.
    if (SECRET_PATTERN.test(note) || SECRET_PATTERN.test(quote) || SECRET_PATTERN.test(title)) {
      continue;
    }
    const noteKey = normalizeMemoryNote(note);
    if (!noteKey || seenQuotes.has(quoteKey)) continue;
    const already = [...known, ...accepted.map((entry) => normalizeMemoryNote(entry.note))];
    if (
      already.some(
        (have) =>
          memoryNotesOverlap(have, noteKey) || memoryNotesOverlap(have, normalizeMemoryNote(quote)),
      )
    ) {
      continue;
    }
    seenQuotes.add(quoteKey);
    accepted.push({ title: title || clip(note, TITLE_MAX), note, quote });
  }
  return accepted;
}
