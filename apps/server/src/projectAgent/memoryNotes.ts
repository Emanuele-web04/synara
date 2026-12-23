export const normalizeMemoryNote = (value: string) =>
  value
    .toLowerCase()
    // Letters and digits of any script: a note in Chinese or Russian must not normalize to "".
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

export const memoryNoteBody = (content: string) =>
  normalizeMemoryNote(content.replace(/^#[^\n]*\n/, ""));

export const memoryNotesOverlap = (have: string, wanted: string) =>
  have === wanted ||
  (have.length >= 40 && wanted.length >= 40 && (have.includes(wanted) || wanted.includes(have)));
