// FILE: replyImages.ts
// Purpose: The pictures in a mate's reply, taken out of its words so the thread draws them as small
//          previews under the bubble (the way the chat sends a user's images apart from the text):
//          Markdown images (`![Dark](/tmp/shot.png)`, local or remote), ordinary Markdown links to a
//          local image file (`[Prima](/tmp/before.png)`) and the reply's image attachments. The rest
//          of the words stay as written: other links, code (fenced or inline), tables and linked
//          images keep their Markdown, and the "·" or "," that only stood between pictures goes
//          with them, as does a line or list item left empty. Each picture shows once, in reading
//          order, under its first label; remote addresses written as plain links stay links, so a
//          reply never makes the app fetch a URL it did not already load.
// Layer: SynMate thread logic
// Exports: splitReplyImages, ReplyImage, ReplyImages

import { decodeString } from "micromark-util-decode-string";

import {
  isLocalImageMarkdownSrc,
  localImageFileName,
  normalizeMarkdownImagePath,
} from "~/lib/localImageUrls";
import type { ChatAttachment } from "~/types";

export interface ReplyImage {
  /** Stable across streamed tokens and reopening: the normalized source or the attachment id. */
  readonly key: string;
  /** What the reply wrote: a local path, a remote address, or the attachment's preview URL. */
  readonly src: string;
  /** The words the reply gave it (link text or alt text), or the file's name. */
  readonly label: string;
  /** local: a file on the host (or an attachment alias), loaded through the authorized preview
   * route; remote: an address the reply embedded as an image; attachment: an image attachment the
   * reply carries without naming it. */
  readonly kind: "local" | "remote" | "attachment";
  /** A managed attachment that stands for the written path. */
  readonly attachmentId?: string;
  /** An attachment's downscaled copy for the tile (`src` stays the original for the viewer). */
  readonly thumbnailSrc?: string;
}

export interface ReplyImages {
  /** The reply's words without the pictures. */
  readonly text: string;
  readonly images: readonly ReplyImage[];
}

type ImageAttachment = Extract<ChatAttachment, { type: "image" }>;

const TABLE_ROW = /^\s*\|/;
/** Marks that only separate pictures ("Prima · Dopo · Dark", "a, b", "a | b"). */
const SEPARATOR_GAP = /^[\s·•|,/–—]*$/;
const LEADING_SEPARATOR = /^[ \t]*[·•|,–—]?[ \t]*/;
const TRAILING_SEPARATOR = /[ \t]*[·•|,–—]?[ \t]*$/;
/** A line left with nothing but its list or quote marker. */
const EMPTY_LINE = /^\s*(?:>\s*)*(?:(?:[-*+]|\d{1,9}[.)])\s*)?$/;
const CLOSING = /^[)\]}.,;:!?]/;
const OPENING = /[([{]$/;
const REMOTE_IMAGE = /^(?:https?:\/\/|data:image\/)/i;

interface Found {
  readonly start: number;
  readonly end: number;
  readonly image: ReplyImage;
}

/** The end of a `[label]` that opens at `open` (its closing bracket), or -1. */
function labelEnd(line: string, open: number): number {
  let depth = 0;
  for (let index = open; index < line.length; index += 1) {
    const char = line[index];
    if (char === "\\") {
      index += 1;
    } else if (char === "`") {
      const close = line.indexOf("`", index + 1);
      if (close < 0) return -1;
      index = close;
    } else if (char === "[") {
      depth += 1;
    } else if (char === "]") {
      depth -= 1;
      if (depth === 0) return index;
    }
  }
  return -1;
}

/** The destination of `(dest "title")` opening at `open`: the address and the closing paren. */
function destination(
  line: string,
  open: number,
): { readonly dest: string; readonly end: number } | null {
  let index = open + 1;
  while (line[index] === " ") index += 1;
  let dest: string;
  if (line[index] === "<") {
    const close = line.indexOf(">", index + 1);
    if (close < 0) return null;
    dest = line.slice(index + 1, close);
    index = close + 1;
  } else {
    const begin = index;
    let depth = 0;
    for (; index < line.length; index += 1) {
      const char = line[index]!;
      if (char === "\\") {
        index += 1;
      } else if (char === "(") {
        depth += 1;
      } else if (char === ")") {
        if (depth === 0) break;
        depth -= 1;
      } else if (/\s/.test(char)) {
        break;
      }
    }
    dest = line.slice(begin, index);
  }
  while (line[index] === " ") index += 1;
  const quote = line[index];
  if (quote === '"' || quote === "'") {
    const close = line.indexOf(quote, index + 1);
    if (close < 0) return null;
    index = close + 1;
    while (line[index] === " ") index += 1;
  }
  if (line[index] !== ")" || !dest) return null;
  return { dest: decodeString(dest), end: index + 1 };
}

function plainLabel(label: string): string {
  return label
    .replace(/\\(.)/g, "$1")
    .replace(/[*_`~]/g, "")
    .trim();
}

/** The pictures written on one line (outside code spans), in order. */
function findOnLine(line: string, attachmentIds: ReadonlyMap<string, string>): readonly Found[] {
  const found: Found[] = [];
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index];
    if (char === "\\") {
      index += 1;
      continue;
    }
    if (char === "`") {
      const run = /^`+/.exec(line.slice(index))![0];
      const close = line.indexOf(run, index + run.length);
      if (close < 0) {
        index += run.length - 1;
        continue;
      }
      index = close + run.length - 1;
      continue;
    }
    if (char !== "[") continue;
    const isImage = line[index - 1] === "!" && line[index - 2] !== "\\";
    const close = labelEnd(line, index);
    if (close < 0 || line[close + 1] !== "(") continue;
    const target = destination(line, close + 1);
    if (!target) continue;
    const label = line.slice(index + 1, close);
    const start = isImage ? index - 1 : index;
    // A linked image belongs to its link: it stays as written.
    if (!isImage && label.includes("![")) {
      index = target.end - 1;
      continue;
    }
    const dest: string = target.dest;
    const normalized = normalizeMarkdownImagePath(dest);
    const attachmentId = attachmentIds.get(normalized);
    const localFile: boolean = isLocalImageMarkdownSrc(dest);
    const local = attachmentId !== undefined || localFile;
    const remote = isImage && !local && REMOTE_IMAGE.test(dest.trim());
    if (local || remote) {
      const name = plainLabel(label) || localImageFileName(target.dest);
      found.push({
        start,
        end: target.end,
        image: {
          key: attachmentId ? `attachment:${attachmentId}` : remote ? dest : normalized,
          src: target.dest,
          label: name,
          kind: local ? "local" : "remote",
          ...(attachmentId ? { attachmentId } : {}),
        },
      });
    }
    index = target.end - 1;
  }
  return found;
}

/** The line without its pictures, with the separators and spaces that stood around them. */
function removeFromLine(line: string, found: readonly Found[]): string {
  // Neighbouring pictures with only separators between them go as one run.
  const runs: { start: number; end: number }[] = [];
  for (const item of found) {
    const last = runs.at(-1);
    if (last && SEPARATOR_GAP.test(line.slice(last.end, item.start))) {
      last.end = item.end;
    } else {
      runs.push({ start: item.start, end: item.end });
    }
  }
  let result = "";
  let cursor = 0;
  for (const run of runs) {
    let before = result + line.slice(cursor, run.start);
    let after = line.slice(run.end);
    const indent = /^\s*(?:>\s*)*(?:(?:[-*+]|\d{1,9}[.)])\s+)?/.exec(before)![0];
    const beforeText = before.slice(indent.length).replace(TRAILING_SEPARATOR, "");
    before = indent + beforeText;
    const lead = LEADING_SEPARATOR.exec(after)![0];
    after = after.slice(lead.length);
    // "Result: [shot](s.png)." keeps its colon, not a stray period after it.
    if (/[:.,;!?]$/.test(beforeText) && /^[.,;]/.test(after)) after = after.slice(1);
    const joinWithSpace =
      beforeText.length > 0 && after.length > 0 && !CLOSING.test(after) && !OPENING.test(before);
    result = before + (joinWithSpace ? " " : "");
    cursor = line.length - after.length;
  }
  return result + line.slice(cursor);
}

const FENCE_OPEN = /^(?:[ \t]*>[ \t]?)*[ \t]*(`{3,}|~{3,})/;
const INDENTED_CODE = /^(?:[ \t]*>[ \t]?)*(?: {4}|\t)/;
const GFM_TABLE_DELIMITER =
  /^(?:[ \t]*>[ \t]?)*[ \t]*\|?[ \t]*:?-{1,}:?[ \t]*(?:\|[ \t]*:?-{1,}:?[ \t]*)+\|?[ \t]*$/;

/**
 * Single-pass O(N) line classifier for fenced code blocks (including inside quotes/lists),
 * indented code blocks, and GFM tables (with or without leading pipes) — avoids running a full
 * mdast/micromark parse on every streamed Mate reply.
 */
function markdownProtectedLines(lines: readonly string[]): ReadonlySet<number> | null {
  let protectedSet: Set<number> | null = null;
  const mark = (index: number) => {
    protectedSet ??= new Set<number>();
    protectedSet.add(index);
  };

  let fenceChar: "`" | "~" | null = null;
  let fenceLen = 0;
  let prevBlank = true;
  let inIndentedCode = false;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!;
    const strippedQuote = line.replace(/^(?:[ \t]*>[ \t]?)+/, "");
    const isBlank = strippedQuote.trim().length === 0;

    if (fenceChar !== null) {
      mark(i);
      const closeMatch = new RegExp(`^[ \\t]*${fenceChar}{${fenceLen},}[ \\t]*$`).exec(
        strippedQuote,
      );
      if (closeMatch) {
        fenceChar = null;
        fenceLen = 0;
      }
      prevBlank = false;
      inIndentedCode = false;
      continue;
    }

    // Indented code (4 spaces or tab after a blank line) takes precedence over fences in CommonMark
    // so an indented example like `    ```md` does not open an unclosed fenced block.
    if (!isBlank && (prevBlank || inIndentedCode) && INDENTED_CODE.test(line)) {
      mark(i);
      inIndentedCode = true;
      prevBlank = false;
      continue;
    }
    inIndentedCode = false;

    const openMatch = FENCE_OPEN.exec(line);
    if (openMatch) {
      const marker = openMatch[1]!;
      const rest = line.slice(openMatch[0].length);
      // Backtick info strings cannot contain backticks (CommonMark).
      if (marker[0] !== "`" || !rest.includes("`")) {
        fenceChar = marker[0] as "`" | "~";
        fenceLen = marker.length;
        mark(i);
        prevBlank = false;
        continue;
      }
    }

    // GFM table: header row containing `|` followed by a delimiter row.
    if (
      !isBlank &&
      line.includes("|") &&
      i + 1 < lines.length &&
      GFM_TABLE_DELIMITER.test(lines[i + 1]!)
    ) {
      mark(i);
      mark(i + 1);
      i += 1;
      while (i + 1 < lines.length) {
        const next = lines[i + 1]!;
        if (next.trim().length === 0 || !next.includes("|")) break;
        i += 1;
        mark(i);
      }
      prevBlank = false;
      continue;
    }

    prevBlank = isBlank;
  }

  return protectedSet;
}

/**
 * Splits a mate's reply into its words and its pictures. `attachments` are the reply's own: an
 * image attachment whose source path the reply writes stands for that path, and one the reply
 * never names is added after the written ones.
 */
export function splitReplyImages(
  text: string,
  attachments?: readonly ChatAttachment[] | undefined,
): ReplyImages {
  const imageAttachments = (attachments ?? []).filter(
    (attachment): attachment is ImageAttachment => attachment.type === "image",
  );
  const attachmentIds = new Map<string, string>();
  for (const attachment of imageAttachments) {
    if (attachment.sourcePath) attachmentIds.set(attachment.sourcePath, attachment.id);
  }
  const images: ReplyImage[] = [];
  const seen = new Set<string>();
  // Cheap check first: most replies carry no picture and keep their text untouched.
  const mayHavePictures = text.includes("](");
  const lines = mayHavePictures ? text.split("\n") : [];
  const kept: string[] = [];
  const protectedLines = mayHavePictures ? markdownProtectedLines(lines) : null;
  let dropped = false;
  for (const [index, line] of lines.entries()) {
    if (protectedLines?.has(index)) {
      kept.push(line);
      dropped = false;
      continue;
    }
    const found = TABLE_ROW.test(line) ? [] : findOnLine(line, attachmentIds);
    if (found.length === 0) {
      // A blank line right after a dropped one would leave two blank lines.
      if (dropped && line.trim() === "" && (kept.length === 0 || kept.at(-1)!.trim() === "")) {
        continue;
      }
      dropped = false;
      kept.push(line);
      continue;
    }
    for (const item of found) {
      if (seen.has(item.image.key)) continue;
      seen.add(item.image.key);
      images.push(item.image);
    }
    const rest = removeFromLine(line, found);
    if (EMPTY_LINE.test(rest)) {
      dropped = true;
      continue;
    }
    dropped = false;
    kept.push(rest);
  }
  const hasWrittenImages = images.length > 0;
  for (const attachment of imageAttachments) {
    const key = `attachment:${attachment.id}`;
    const src = attachment.previewUrl ?? attachment.thumbnailUrl;
    if (seen.has(key) || !src) continue;
    seen.add(key);
    images.push({
      key,
      src,
      label: attachment.name,
      kind: "attachment",
      ...(attachment.thumbnailUrl ? { thumbnailSrc: attachment.thumbnailUrl } : {}),
    });
  }
  if (images.length === 0) return { text, images };
  const words = hasWrittenImages
    ? kept
        .join("\n")
        .replace(/^\s*\n/, "")
        .replace(/(?:\n[\t \r]*)+$/, "")
    : text;
  return { text: words, images };
}
