// FILE: memoryNotes.ts
// Purpose: How Hub memory notes are compared: the normalized form `synara_project_remember` uses
//          to find a note that is already saved, shared with the mates' background memory capture
//          so both agree on what counts as the same note.
// Layer: Pure domain logic (no I/O)
// Exports: normalizeMemoryNote, memoryNoteBody, memoryNotesOverlap

/** Lowercase letters and digits (any script) only, single spaces: punctuation and case never make a new note. */
export const normalizeMemoryNote = (value: string) =>
  value
    .toLowerCase()
    // Letters and digits of any script: a note in Chinese or Russian must not normalize to "".
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

/** A saved note's normalized body: its `# title` line left out. */
export const memoryNoteBody = (content: string) =>
  normalizeMemoryNote(content.replace(/^#[^\n]*\n/, ""));

/**
 * Whether two normalized notes are the same memory: equal, or (both at least 40 characters) one
 * contains the other. `synara_project_remember` writes the longer one over the shorter.
 */
export const memoryNotesOverlap = (have: string, wanted: string) =>
  have === wanted ||
  (have.length >= 40 && wanted.length >= 40 && (have.includes(wanted) || wanted.includes(have)));
