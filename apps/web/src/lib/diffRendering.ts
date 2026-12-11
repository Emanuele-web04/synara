// FILE: diffRendering.ts
// Purpose: Shared helpers for rendering, caching, copying, and summarizing git patches.
// Layer: Web diff utilities
// Depends on: @pierre/diffs patch parsing

import { parsePatchFiles } from "@pierre/diffs";
import type { FileDiffMetadata } from "@pierre/diffs/react";
import {
  compareDiffPaths,
  DIFF_THEME_NAMES,
  fileDiffStatsByPath,
  fnv1a32,
  resolveDiffEntryByPath,
  resolveDiffThemeName,
  resolveFileDiffStatByChangedPath,
  splitRepoRelativePath,
  type DiffThemeName,
  type FileDiffStat,
} from "./diffTheme";

export {
  compareDiffPaths,
  DIFF_THEME_NAMES,
  fileDiffStatsByPath,
  fnv1a32,
  resolveDiffEntryByPath,
  resolveDiffThemeName,
  resolveFileDiffStatByChangedPath,
  splitRepoRelativePath,
  type DiffThemeName,
  type FileDiffStat,
};

// The `unsafeCSS` payload is identical per theme and only ever has two values,
// so cache it instead of rebuilding the (large) template string per file/render.
const diffPanelUnsafeCssCache = new Map<"light" | "dark", string>();

// Themed CSS injected into the @pierre/diffs shadow markup so the diff viewer
// adopts the app's chat code font and themed addition/deletion backgrounds.
// Shared by every diff surface (turn diffs, repo diffs, the git pane) so they
// render consistently — previously the git pane omitted this entirely.
export function buildDiffPanelUnsafeCSS(theme: "light" | "dark"): string {
  const cached = diffPanelUnsafeCssCache.get(theme);
  if (cached) {
    return cached;
  }
  const css = `
:host {
  /* Route diff hunks through the chat code font; keep file headers on the UI stack. */
  --diffs-font-family: var(--font-chat-code-family);
  --diffs-header-font-family: var(--font-ui-family);
  /* Honor the user-chosen chat code font size from settings instead of the library default (13px). */
  --diffs-font-size: var(--app-font-size-chat-code, 11px);
  /* Match the app chrome — set on :host so hunk rows/gutters/separators inherit. The fill
     is the theme background unless the host surface clears it (--app-code-viewer-surface,
     whole-window glass in the right dock; see index.css). */
  --synara-code-surface: var(--app-code-viewer-surface, var(--background));
  /* Sticky chrome that content scrolls under stays dense even on a clear viewer. */
  --synara-code-sticky-surface: var(--app-code-viewer-sticky-surface, var(--synara-code-surface));
  --diffs-bg: var(--synara-code-surface) !important;
  --diffs-light-bg: var(--synara-code-surface) !important;
  --diffs-dark-bg: var(--synara-code-surface) !important;
  --diffs-token-light-bg: transparent;
  --diffs-token-dark-bg: transparent;

  --diffs-bg-context-override: var(--synara-code-surface) !important;
  --diffs-bg-context-number-override: var(--synara-code-surface) !important;
  /* Change/hover tints keep their theme backing: mixing a clear context surface would
     reduce the accent to a nearly invisible alpha over arbitrary window backdrops. */
  --diffs-bg-hover-override: color-mix(in srgb, var(--background) 96%, var(--foreground)) !important;
  --diffs-bg-separator-override: color-mix(in srgb, var(--background) 95%, var(--foreground)) !important;
  --diffs-bg-buffer-override: color-mix(in srgb, var(--background) 92%, var(--foreground)) !important;

  --diffs-bg-addition-override: color-mix(in srgb, var(--background) 92%, var(--success)) !important;
  --diffs-bg-addition-number-override: color-mix(in srgb, var(--background) 88%, var(--success)) !important;
  --diffs-bg-addition-hover-override: color-mix(in srgb, var(--background) 85%, var(--success)) !important;
  --diffs-bg-addition-emphasis-override: color-mix(in srgb, var(--background) 80%, var(--success)) !important;

  --diffs-bg-deletion-override: color-mix(in srgb, var(--background) 92%, var(--destructive)) !important;
  --diffs-bg-deletion-number-override: color-mix(in srgb, var(--background) 88%, var(--destructive)) !important;
  --diffs-bg-deletion-hover-override: color-mix(in srgb, var(--background) 85%, var(--destructive)) !important;
  --diffs-bg-deletion-emphasis-override: color-mix(
    in srgb,
    var(--background) 80%,
    var(--destructive)
  ) !important;

  /* Force the derived tokens Pierre reads for hunk rows (not only the *-override knobs).
     Do not pin --diffs-line-bg on :host — addition/deletion rows set that per line-type. */
  --diffs-bg-context: var(--synara-code-surface) !important;
  --diffs-bg-context-number: var(--synara-code-surface) !important;
  --diffs-bg-buffer: color-mix(in srgb, var(--background) 92%, var(--foreground)) !important;
  --diffs-bg-separator: color-mix(in srgb, var(--background) 95%, var(--foreground)) !important;
  --diffs-bg-addition: color-mix(in srgb, var(--background) 92%, var(--success)) !important;
  --diffs-bg-addition-number: color-mix(in srgb, var(--background) 88%, var(--success)) !important;
  --diffs-bg-addition-hover: color-mix(in srgb, var(--background) 85%, var(--success)) !important;
  --diffs-bg-addition-emphasis: color-mix(in srgb, var(--background) 80%, var(--success)) !important;
  --diffs-bg-deletion: color-mix(in srgb, var(--background) 92%, var(--destructive)) !important;
  --diffs-bg-deletion-number: color-mix(in srgb, var(--background) 88%, var(--destructive)) !important;
  --diffs-bg-deletion-hover: color-mix(in srgb, var(--background) 85%, var(--destructive)) !important;
  --diffs-bg-deletion-emphasis: color-mix(in srgb, var(--background) 80%, var(--destructive)) !important;

  font-family: var(--font-chat-code-family) !important;
  font-size: var(--app-font-size-chat-code, 11px) !important;
  background-color: var(--synara-code-surface) !important;
}

/* Pierre blends each changed row against --diffs-bg again, so a clear context surface would
   wash the change tint out. Rows are backed by the theme, or on a clear viewer by a sheer
   accent tint of their own (--app-code-viewer-*-row, index.css) so they stay glass. */
[data-line-type="change-addition"] {
  --diffs-bg: var(--app-code-viewer-addition-row, var(--background)) !important;
}

[data-line-type="change-deletion"] {
  --diffs-bg: var(--app-code-viewer-deletion-row, var(--background)) !important;
}

[data-diffs-header],
[data-diff],
[data-file],
[data-error-wrapper],
[data-virtualizer-buffer] {
  --diffs-font-size: var(--app-font-size-chat-code, 11px) !important;
  --diffs-bg: var(--synara-code-surface) !important;
  --diffs-light-bg: var(--synara-code-surface) !important;
  --diffs-dark-bg: var(--synara-code-surface) !important;
  --diffs-bg-context: var(--synara-code-surface) !important;
  --diffs-bg-context-number: var(--synara-code-surface) !important;
  background-color: var(--synara-code-surface) !important;
}

/* Unmodified hunk chrome — pin to theme background without wiping +/- tints. */
[data-line-type="context"],
[data-line-type="context-expanded"],
[data-column-number]:where([data-line-type="context"], [data-line-type="context-expanded"]),
[data-gutter-buffer="buffer"],
[data-separator],
[data-separator-wrapper],
[data-separator-content] {
  --diffs-line-bg: var(--synara-code-surface) !important;
  background-color: var(--synara-code-surface) !important;
}

[data-diff],
[data-file],
[data-error-wrapper],
[data-virtualizer-buffer] {
  /* Re-assert the code font inside diff hunks because these nodes live in shadow-rooted markup. */
  --diffs-font-family: var(--font-chat-code-family) !important;
  font-family: var(--font-chat-code-family) !important;
  font-size: var(--app-font-size-chat-code, 11px) !important;
}

[data-file-info] {
  font-family: var(--font-ui-family) !important;
  font-size: var(--app-font-size-ui, 12px) !important;
  background-color: var(--synara-code-surface) !important;
  border-block-color: var(--border) !important;
  color: var(--foreground) !important;
}

/* Sticky header chrome. Layout for the custom slot only — do not zero-out
   Pierre's default header padding (that clips path/+N text). */
[data-diffs-header] {
  --diffs-header-font-family: var(--font-ui-family) !important;
  font-family: var(--font-ui-family) !important;
  font-size: var(--app-font-size-ui, 12px) !important;
  position: sticky !important;
  top: 0;
  z-index: 4;
  background-color: var(--synara-code-sticky-surface) !important;
  border-bottom: 1px solid var(--border) !important;
  cursor: pointer;
}

[data-diffs-header="custom"] {
  display: flex !important;
  align-items: center !important;
  min-height: 0 !important;
  padding: 0 !important;
}

::slotted([slot="header-custom"]) {
  display: flex !important;
  width: 100% !important;
  min-width: 0 !important;
  flex: 1 1 auto !important;
}

/* On a clear viewer the sticky gutter has no fill to hide the code that scrolls under it,
   so it takes the dense one as soon as the row scrolls sideways. Inert on an opaque viewer:
   the host leaves the animation name unset. */
@keyframes synara-code-gutter-backing {
  from {
    background-color: transparent;
  }
  to {
    background-color: var(--synara-code-sticky-surface);
  }
}

[data-overflow="scroll"] [data-gutter] {
  /* Longhands: in the shorthand a fallback \`none\` would parse as the fill mode. */
  animation-name: var(--app-code-viewer-gutter-animation, none);
  animation-timing-function: linear;
  animation-fill-mode: both;
  animation-timeline: scroll(inline nearest);
  animation-range: 0 1px;
}

/* Give gutters a little air so line numbers aren't clipped by the card edge. */
[data-column-number] {
  padding-left: 1.25ch !important;
}

/* Every number rendered inside a diff reads in the UI font (with tabular figures
   so columns still line up), not the mono code font: gutter line numbers and the
   "N unmodified lines" separators. The library pins these to --diffs-font-family
   from the hunk body, so each needs an explicit override. */
[data-line-number-content],
[data-column-number],
[data-unmodified-lines] {
  font-family: var(--font-ui-family) !important;
  font-variant-numeric: tabular-nums !important;
}
`;
  diffPanelUnsafeCssCache.set(theme, css);
  return css;
}

const FNV_OFFSET_BASIS_32 = 0x811c9dc5;
const FNV_PRIME_32 = 0x01000193;
const SECONDARY_HASH_SEED = 0x9e3779b9;
const SECONDARY_HASH_MULTIPLIER = 0x85ebca6b;

export function buildPatchCacheKey(patch: string, scope = "diff-panel"): string {
  const normalizedPatch = patch.trim();
  const primary = fnv1a32(normalizedPatch, FNV_OFFSET_BASIS_32, FNV_PRIME_32).toString(36);
  const secondary = fnv1a32(
    normalizedPatch,
    SECONDARY_HASH_SEED,
    SECONDARY_HASH_MULTIPLIER,
  ).toString(36);
  return `${scope}:${normalizedPatch.length}:${primary}:${secondary}`;
}

export const PARTIAL_DIFF_COPY_NOTICE =
  "[Synara: partial diff. Output was truncated at the size limit; some files or changes may be missing.]";

// Returns copyable source text for diff surfaces without depending on virtualized DOM rows.
// A truncation notice travels with partial clipboard content so it cannot be mistaken for a
// complete patch after it leaves Synara.
export function resolveDiffCopyText(patch: string | undefined, truncated = false): string | null {
  if (typeof patch !== "string") {
    return null;
  }
  if (patch.trim().length === 0) {
    return null;
  }
  const noticeSeparator = patch.endsWith("\n") ? "\n" : "\n\n";
  return truncated ? `${patch}${noticeSeparator}${PARTIAL_DIFF_COPY_NOTICE}\n` : patch;
}

export type RenderablePatch =
  | {
      kind: "files";
      files: FileDiffMetadata[];
    }
  | {
      kind: "raw";
      text: string;
      reason: string;
    };

const PATCH_FILE_BOUNDARY_PATTERN = /^diff --git /gm;

const GIT_QUOTED_ESCAPE_BYTES: Record<string, number> = {
  a: 0x07,
  b: 0x08,
  t: 0x09,
  n: 0x0a,
  v: 0x0b,
  f: 0x0c,
  r: 0x0d,
  '"': 0x22,
  "\\": 0x5c,
};

/**
 * Decode a C-style git quoted path such as `"a/caf\303\251.txt"`. The parser leaves
 * the quotes and octal escapes in place, and the discard request needs the real
 * file name bytes.
 */
function decodeGitQuotedPath(value: string): string | undefined {
  if (value.length < 2 || !value.startsWith('"') || !value.endsWith('"')) return undefined;
  const body = value.slice(1, -1);
  const bytes: number[] = [];
  const encoder = new TextEncoder();
  for (let index = 0; index < body.length; index += 1) {
    const char = body[index]!;
    if (char !== "\\") {
      bytes.push(...encoder.encode(char));
      continue;
    }
    const escaped = body[index + 1];
    if (escaped === undefined) return undefined;
    index += 1;
    const escapeByte = GIT_QUOTED_ESCAPE_BYTES[escaped];
    if (escapeByte !== undefined) {
      bytes.push(escapeByte);
      continue;
    }
    if (escaped >= "0" && escaped <= "7") {
      let octal = escaped;
      while (octal.length < 3) {
        const next = body[index + 1];
        if (next === undefined || next < "0" || next > "7") break;
        octal += next;
        index += 1;
      }
      bytes.push(Number.parseInt(octal, 8));
      continue;
    }
    return undefined;
  }
  return new TextDecoder().decode(new Uint8Array(bytes));
}

function readHeaderPath(value: string, prefix?: "a/" | "b/"): string | undefined {
  // Git appends a TAB after a path that contains a space, so the TAB marks the
  // end of the name when the header is unquoted.
  const tabIndex = value.indexOf("\t");
  const raw = tabIndex === -1 ? value : value.slice(0, tabIndex);
  if (raw === "/dev/null") return undefined;
  const decoded = raw.startsWith('"') ? decodeGitQuotedPath(raw) : raw;
  if (decoded === undefined) return undefined;
  if (prefix === undefined) return decoded;
  return decoded.startsWith(prefix) ? decoded.slice(prefix.length) : decoded;
}

/**
 * Read both sides of a `diff --git` header. It is the only place a mode-only or
 * binary change carries its path: git emits no `---` / `+++` lines when there is
 * no content hunk, and the parser then reports the path with its trailing space
 * trimmed.
 */
function readDiffHeaderPaths(line: string): {
  oldPath: string | undefined;
  newPath: string | undefined;
} {
  const rest = line.slice("diff --git ".length);
  // Quoted form: `diff --git "a/old" "b/new"`. Each half is C-quoted on its own.
  const quotedSeparator = rest.startsWith('"') ? rest.indexOf('" "') : -1;
  if (quotedSeparator !== -1) {
    return {
      oldPath: readHeaderPath(rest.slice(0, quotedSeparator + 1), "a/"),
      newPath: readHeaderPath(rest.slice(quotedSeparator + 2), "b/"),
    };
  }
  // Unquoted form: split at the space before the new side's `b/` prefix. A real
  // path can itself contain ` b/` (`x b/y`), so try every occurrence and take
  // the first split whose two sides name the same path, which is the shape
  // mode-only, binary and empty changes emit.
  for (
    let separator = rest.indexOf(" b/");
    separator !== -1;
    separator = rest.indexOf(" b/", separator + 1)
  ) {
    const oldPath = readHeaderPath(rest.slice(0, separator), "a/");
    const newPath = readHeaderPath(rest.slice(separator + 1), "b/");
    if (oldPath !== undefined && oldPath === newPath) return { oldPath, newPath };
  }
  return { oldPath: undefined, newPath: undefined };
}

/**
 * `parsePatchFiles` trims the path it reads from an unquoted `---` / `+++` header,
 * which drops a significant trailing space from a real file name (`notes `), and it
 * leaves git's C-style quoting in place. Recover the exact bytes from the raw
 * segment instead.
 */
function recoverSegmentPaths(segment: string): {
  oldPath: string | undefined;
  newPath: string | undefined;
} {
  let oldPath: string | undefined;
  let newPath: string | undefined;
  let renameFrom: string | undefined;
  let renameTo: string | undefined;
  let diffHeader: string | undefined;
  for (const line of segment.split("\n")) {
    // Header lines only: a removed line such as `--- drop legacy index` inside a
    // hunk must not be mistaken for a file header.
    if (line.startsWith("@@")) break;
    if (line.startsWith("diff --git ")) diffHeader ??= line;
    else if (line.startsWith("--- ")) oldPath ??= readHeaderPath(line.slice(4), "a/");
    else if (line.startsWith("+++ ")) newPath ??= readHeaderPath(line.slice(4), "b/");
    else if (line.startsWith("rename from ")) renameFrom ??= readHeaderPath(line.slice(12));
    else if (line.startsWith("rename to ")) renameTo ??= readHeaderPath(line.slice(10));
  }
  if (oldPath === undefined && newPath === undefined && diffHeader !== undefined) {
    const recovered = readDiffHeaderPaths(diffHeader);
    // Mode-only and binary changes name the same path on both sides; a different
    // split means the header is ambiguous, so keep the parser's name instead of
    // inventing a path.
    if (recovered.oldPath !== undefined && recovered.oldPath === recovered.newPath) {
      oldPath = recovered.oldPath;
      newPath = recovered.newPath;
    }
  }
  return { oldPath: oldPath ?? renameFrom, newPath: newPath ?? renameTo };
}

function applyRecoveredPaths(file: FileDiffMetadata, segment: string): FileDiffMetadata {
  const { oldPath, newPath } = recoverSegmentPaths(segment);
  const name = file.type === "deleted" ? (oldPath ?? newPath) : (newPath ?? oldPath);
  if (name === undefined) return file;
  // `prevName` is only meaningful for a rename; the parser also fills it for added
  // files, where it is `/dev/null` and must stay untouched.
  const prevName =
    file.prevName === undefined ? undefined : oldPath === undefined ? file.prevName : oldPath;
  if (name === file.name && prevName === file.prevName) return file;
  return { ...file, name, ...(prevName === undefined ? {} : { prevName }) };
}

export function splitPatchIntoFileSegments(patch: string): string[] {
  const boundaries: number[] = [];
  for (const match of patch.matchAll(PATCH_FILE_BOUNDARY_PATTERN)) {
    boundaries.push(match.index);
  }
  if (boundaries.length <= 1) {
    return [patch];
  }
  const segments: string[] = [];
  let start = 0;
  for (const boundary of boundaries.slice(1)) {
    segments.push(patch.slice(start, boundary));
    start = boundary;
  }
  segments.push(patch.slice(start));
  return segments;
}

export function getRenderablePatch(
  patch: string | undefined,
  cacheScope = "diff-panel",
): RenderablePatch | null {
  if (!patch) return null;
  // Keep the patch's final line intact: git leaves a significant trailing space
  // on an unquoted `rename to b ` line, which trimming would drop. Only leading
  // blank lines are noise, so remove those and leave the rest untouched.
  const normalizedPatch = patch.replace(/^(?:\s*\n)+/, "");
  if (normalizedPatch.trim().length === 0) return null;

  try {
    const files = splitPatchIntoFileSegments(normalizedPatch).flatMap((segment) => {
      const parsedFiles = parsePatchFiles(segment, buildPatchCacheKey(segment, cacheScope)).flatMap(
        (parsedPatch) => parsedPatch.files,
      );
      if (parsedFiles.length !== 1) return parsedFiles;
      const [file] = parsedFiles;
      return file ? [applyRecoveredPaths(file, segment)] : parsedFiles;
    });
    if (files.length > 0) {
      return { kind: "files", files };
    }

    return {
      kind: "raw",
      text: normalizedPatch,
      reason: "Unsupported diff format. Showing raw patch.",
    };
  } catch {
    return {
      kind: "raw",
      text: normalizedPatch,
      reason: "Failed to parse patch. Showing raw patch.",
    };
  }
}

// Resolve the working-tree-relative path for a parsed file diff. The parser has
// already removed git's own `a/` / `b/` prefixes, so the name is used as-is:
// stripping again would eat a real top-level `a/` or `b/` folder.
export function resolveFileDiffPath(fileDiff: FileDiffMetadata): string {
  return fileDiff.name ?? fileDiff.prevName ?? "";
}

// Resolve the pre-change path for a parsed file diff (the old side of a
// rename/move) exactly as the parser reports it; see `resolveFileDiffPath` for
// why no prefix stripping happens here. Returns null for files that were not
// renamed or moved: the parser also fills `prevName` for added files, where it
// is `/dev/null` or a copy of the new name.
export function resolveFileDiffPrevPath(fileDiff: FileDiffMetadata): string | null {
  if (
    fileDiff.prevName === undefined ||
    (fileDiff.type !== "rename-pure" && fileDiff.type !== "rename-changed")
  ) {
    return null;
  }
  return fileDiff.prevName;
}

// Resolve every index path a parsed file diff touches. A staged rename/move is
// the new path's addition plus the old path's deletion, so resetting only the
// new path would leave the deletion staged. The parser has already removed
// git's own `a/` / `b/` prefixes, so these paths are used as-is: stripping again
// would eat a real top-level `a/` or `b/` folder.
export function resolveFileDiffIndexPaths(fileDiff: FileDiffMetadata): string[] {
  const path = fileDiff.name ?? fileDiff.prevName ?? "";
  const isRename = fileDiff.type === "rename-pure" || fileDiff.type === "rename-changed";
  return isRename && fileDiff.prevName !== undefined ? [path, fileDiff.prevName] : [path];
}

// Symlinks (120000) show their target path but the workspace read/write path
// follows the link, and gitlinks (160000, submodules) are directories in the
// working tree: neither can be edited in place as the text the diff shows.
const UNEDITABLE_GIT_MODES = new Set(["120000", "160000"]);

export function hasUneditableGitMode(fileDiff: FileDiffMetadata): boolean {
  return UNEDITABLE_GIT_MODES.has(fileDiff.mode ?? fileDiff.prevMode ?? "");
}

// Stable identity for a parsed file diff, used as a React key and selection id.
export function buildFileDiffRenderKey(fileDiff: FileDiffMetadata): string {
  return fileDiff.cacheKey ?? `${fileDiff.prevName ?? "none"}:${fileDiff.name}`;
}

export function compareFileDiffByPath(left: FileDiffMetadata, right: FileDiffMetadata): number {
  return compareDiffPaths(resolveFileDiffPath(left), resolveFileDiffPath(right));
}

export function sortFileDiffsByPath(files: ReadonlyArray<FileDiffMetadata>): FileDiffMetadata[] {
  return files.toSorted(compareFileDiffByPath);
}

// Summarize parsed hunks for compact, consistent diff stats across panel chrome.
export function summarizeFileDiffStats(files: ReadonlyArray<FileDiffMetadata>): {
  additions: number;
  deletions: number;
} {
  return files.reduce(
    (total, file) => {
      for (const hunk of file.hunks) {
        total.additions += hunk.additionLines;
        total.deletions += hunk.deletionLines;
      }
      return total;
    },
    { additions: 0, deletions: 0 },
  );
}

export function summarizeRenderablePatchStats(
  renderable: RenderablePatch | null | undefined,
): { additions: number; deletions: number; fileCount: number } | null {
  if (!renderable || renderable.kind !== "files" || renderable.files.length === 0) {
    return null;
  }
  return { ...summarizeFileDiffStats(renderable.files), fileCount: renderable.files.length };
}

export function summarizePatchTotals(
  patch: string | undefined,
): { additions: number; deletions: number; fileCount: number } | null {
  const renderable = getRenderablePatch(patch, "diff-panel:stats");
  return summarizeRenderablePatchStats(renderable);
}
