import {
  MEMORY_NOTES_EXTRACTION_MAX,
  memoryNotesMessagesInPrompt,
} from "../git/textGenerationShared.ts";
import { memoryNotesOverlap, normalizeMemoryNote } from "../projectAgent/memoryNotes.ts";

export const MEMORY_CAPTURE_QUIET_MS = 2 * 60_000;
export const MEMORY_CAPTURE_MIN_MESSAGES = 3;
export const MEMORY_CAPTURE_EAGER_MESSAGES = 6;
export const MEMORY_CAPTURE_BATCH_MAX = 12;
export const MEMORY_CAPTURE_LOOKBACK_MS = 24 * 60 * 60_000;
export const MEMORY_CAPTURE_RETRY_MS = 10 * 60_000;

const TITLE_MAX = 60;
const NOTE_MAX = 400;
const QUOTE_MAX = 300;
const QUOTE_MIN = 8;

export interface CaptureMessage {
  readonly id: string;
  readonly text: string;
  readonly createdAt: string;
}

export interface MemoryCaptureCursor {
  readonly messageId: string;
  readonly createdAt: string;
}

export interface CapturedNote {
  readonly title: string;
  readonly note: string;
  readonly quote: string;
}

const time = (iso: string) => Date.parse(iso) || 0;

const compareMessages = (
  left: { readonly createdAt: string; readonly id: string },
  right: { readonly createdAt: string; readonly id: string },
) =>
  left.createdAt === right.createdAt
    ? left.id.localeCompare(right.id)
    : time(left.createdAt) - time(right.createdAt) || left.createdAt.localeCompare(right.createdAt);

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
      readonly batch: readonly CaptureMessage[];
      readonly cursor: MemoryCaptureCursor;
    };

const PREFERENCE_CUE =
  /^(?:please |per favore )?(?:remember (?:that |for )|i (?:always )?prefer |from now on[, ]|ricorda(?:ti)? (?:che |per |di |la mia )|preferisco |da ora in poi[, ])/iu;

export function planMemoryCapture(input: {
  readonly pending: readonly CaptureMessage[];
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
  const batch = capped.slice(0, memoryNotesMessagesInPrompt(capped.map((entry) => entry.text)));
  const last = batch.at(-1)!;
  return { kind: "review", batch, cursor: { messageId: last.id, createdAt: last.createdAt } };
}

const oneLine = (text: string) =>
  text
    // eslint-disable-next-line no-control-regex -- stripping control characters is the point
    .replace(/[\x00-\x1F\x7F-\x9F]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();

const clip = (text: string, max: number) =>
  text.length <= max ? text : `${text.slice(0, max - 1).trimEnd()}…`;

const comparable = (text: string) =>
  text
    .toLowerCase()
    .replace(/[‘’`´]/g, "'")
    .replace(/[“”«»]/g, '"')
    .replace(/\s+/g, " ")
    .replace(/^["'\s]+|["'\s.]+$/g, "")
    .trim();

const SECRET_PATTERN =
  /\b(?:sk-[a-z0-9_-]{8,}|gh[pousr]_[a-z0-9]{8,}|xox[a-z]-[a-z0-9-]{8,}|AKIA[0-9A-Z]{12,})|[A-Za-z0-9]{32,}|password\s*[:=]|api[_ -]?key\s*[:=]|secret\s*[:=]|token\s*[:=]/i;

export const canReviewForMemory = (text: string) => !SECRET_PATTERN.test(text);

export const captureNoteBody = (note: string, quote: string) =>
  `${note}\n\nIn the user's words: "${quote}"`;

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
    if (!messages.some((message) => message.includes(quoteKey))) continue;
    const title =
      typeof candidate.title === "string" ? clip(oneLine(candidate.title), TITLE_MAX) : "";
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
