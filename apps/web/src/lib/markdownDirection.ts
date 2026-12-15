export type MarkdownDirection = "rtl" | "ltr";

export interface StrongLetterCounts {
  readonly rtl: number;
  readonly ltr: number;
}

const RTL_LETTER = /[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFF]/u;
const LETTER = /\p{L}/u;

export function countStrongLetters(text: string): StrongLetterCounts {
  let rtl = 0;
  let ltr = 0;

  for (const character of text) {
    if (!LETTER.test(character)) continue;
    if (RTL_LETTER.test(character)) rtl += 1;
    else ltr += 1;
  }

  return { rtl, ltr };
}

/** Each token counts once, so Latin identifiers in a Persian sentence (src/app/layout.tsx, useEffect) do not outvote its words. */
export function countStrongWords(text: string): StrongLetterCounts {
  let rtl = 0;
  let ltr = 0;

  for (const token of text.split(/\s+/)) {
    if (token.length === 0) continue;
    const counts = countStrongLetters(token);
    if (counts.rtl === 0 && counts.ltr === 0) continue;
    if (counts.rtl > counts.ltr) rtl += 1;
    else ltr += 1;
  }

  return { rtl, ltr };
}

export function directionFromCounts(counts: StrongLetterCounts): MarkdownDirection | null {
  if (counts.rtl + counts.ltr === 0) return null;
  return counts.rtl > counts.ltr ? "rtl" : "ltr";
}

export function scriptDirection(text: string): MarkdownDirection | null {
  const words = countStrongWords(text);
  if (words.rtl !== words.ltr) {
    return words.rtl > words.ltr ? "rtl" : "ltr";
  }
  return directionFromCounts(countStrongLetters(text));
}

function stripNonProse(text: string): string {
  const lines = text.split("\n");
  const prose: string[] = [];
  let openFence: string | null = null;

  for (const line of lines) {
    const fence = /^\s{0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (openFence) {
      if (fence && fence[0] === openFence[0] && fence.length >= openFence.length) {
        openFence = null;
      }
      prose.push("");
      continue;
    }
    if (fence) {
      openFence = fence;
      prose.push("");
      continue;
    }
    prose.push(line);
  }

  // Stop at another opener too; streaming leaves incomplete markup common, and each opener must not rescan the same tail.
  return prose
    .join("\n")
    .replace(/`+[^`]*`+/g, " ")
    .replace(/\$\$[\s\S]*?\$\$/g, " ")
    .replace(/\$[^$\n]*\$/g, " ")
    .replace(/!\[[^[\]]*\]\([^()]*\)/g, " ")
    .replace(/\]\([^()]*\)/g, "]")
    .replace(/<https?:\/\/[^<>]*>/gi, " ")
    .replace(/(?:https?:\/\/|www\.)\S+/gi, " ")
    .replace(/(?:^|[\s<])[\w.%+-]+@[a-z\d-]+(?:\.[a-z\d-]+)+/gi, " ")
    .replace(/<\/?[a-z][^<>]*>/gi, " ");
}

export function resolveMarkdownTextDirection(text: string): MarkdownDirection {
  return scriptDirection(stripNonProse(text)) ?? "ltr";
}
