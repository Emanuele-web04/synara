/**
 * Antigravity edit diffs - turns `agy acp` `edit_file` and `write_file` calls
 * into the compact unified patch (`data.unifiedDiff`) that file-change rows
 * already render for other providers.
 *
 * Agy reports an edit as an ACP diff whose `oldText`/`newText` hold the whole
 * file before and after (tens of KB each), with no line numbers, next to a
 * `rawInput` of bare `Target`/`Replacement` snippets (or an `Edits` list).
 * Kept as is, those texts blow the activity budget, get cut to a prefix, and
 * no row shows a diff. This module keeps a bounded patch instead and drops
 * the whole-file texts. Line numbers are only trusted when the file on disk
 * proves where the change sits; anything else is marked `diffUnavailable`
 * rather than drawn as a hunk at line 1.
 *
 * @module AntigravityEditDiff
 */
import { isAbsolute } from "node:path";
import { isPathInside } from "@synara/shared/pathContainment";
import { FILE_HEADERS_ONLY, formatPatch, structuredPatch } from "diff";
import { Effect, type FileSystem } from "effect";

import { readAuthorizedFileBytes } from "../../workspace/readAuthorizedFileBytes.ts";
import type { AcpToolCallState } from "./AcpRuntimeModel.ts";

const EDIT_TOOL_NAMES: ReadonlySet<string> = new Set(["edit_file", "write_file"]);
/** Files and texts above this are not diffed; the turn's checkpoint diff still covers them. */
const MAX_EDIT_FILE_CHARS = 1024 * 1024;
/** Myers edit-distance cap (changed lines), so one call never stalls the event stream. */
const MAX_EDIT_DISTANCE_LINES = 1_000;
/** Serialized patch budget, well inside the 16k activity payload limit. */
const MAX_PATCH_JSON_CHARS = 8_000;
const RAW_INPUT_TEXT_PREVIEW_CHARS = 240;
const RAW_INPUT_EDIT_PREVIEWS = 4;
const RAW_INPUT_TEXT_KEYS = ["Content", "Target", "Replacement"] as const;

export type ReadAntigravityEditedFile = (path: string) => Effect.Effect<string | undefined>;

interface AcpDiffEntry {
  readonly path: string;
  readonly oldText: string | null | undefined;
  readonly newText: string;
}

interface SnippetEdit {
  readonly target: string;
  readonly replacement: string;
}

interface EditCall {
  readonly toolName: string;
  readonly rawInput: Record<string, unknown>;
  /** The one file the call edits; undefined when its diffs disagree. */
  readonly path: string | undefined;
  /** The call's diff when it reported exactly one. */
  readonly diff: AcpDiffEntry | undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const toLf = (text: string) => text.replaceAll("\r\n", "\n");

/**
 * Reads the edited file as it is now. The path comes from agy, so only files inside the
 * session's folders are read, after resolving symlinks; anything else, and unreadable,
 * non-regular, or large files, read as nothing and leave the diff unavailable.
 */
export const readAntigravityEditedFile = (
  fileSystem: FileSystem.FileSystem,
  path: string,
  workspaceRoots: ReadonlyArray<string>,
): Effect.Effect<string | undefined> =>
  Effect.gen(function* () {
    if (!isAbsolute(path)) return undefined;
    for (const root of workspaceRoots) {
      const realRoot = yield* fileSystem.realPath(root).pipe(Effect.orElseSucceed(() => undefined));
      if (realRoot === undefined || (!isPathInside(root, path) && !isPathInside(realRoot, path))) {
        continue;
      }
      const bytes = yield* Effect.tryPromise(() =>
        readAuthorizedFileBytes(path, root, [realRoot], MAX_EDIT_FILE_CHARS, { allowEmpty: true }),
      ).pipe(Effect.orElseSucceed(() => null));
      if (bytes !== null) return bytes.toString("utf8");
    }
    return undefined;
  });

function readDiffEntries(content: unknown): AcpDiffEntry[] {
  if (!Array.isArray(content)) return [];
  return content.flatMap((entry): AcpDiffEntry[] =>
    isRecord(entry) &&
    entry.type === "diff" &&
    typeof entry.path === "string" &&
    typeof entry.newText === "string" &&
    (entry.oldText === undefined || entry.oldText === null || typeof entry.oldText === "string")
      ? [{ path: entry.path, oldText: entry.oldText, newText: entry.newText }]
      : [],
  );
}

function readEditCall(toolCall: AcpToolCallState): EditCall | undefined {
  const rawInput = toolCall.data.rawInput;
  if (!isRecord(rawInput)) return undefined;
  const toolName = rawInput._toolName;
  if (typeof toolName !== "string" || !EDIT_TOOL_NAMES.has(toolName)) return undefined;
  const diffs = readDiffEntries(toolCall.data.content);
  const path = (typeof rawInput.Path === "string" ? rawInput.Path : undefined) ?? diffs[0]?.path;
  return {
    toolName,
    rawInput,
    path: path && diffs.every((diff) => diff.path === path) ? path : undefined,
    diff: diffs.length === 1 ? diffs[0] : undefined,
  };
}

/** A `write_file` diff without `oldText` creates the file, so it starts at line 1. */
const createsFile = (edit: EditCall): edit is EditCall & { readonly diff: AcpDiffEntry } =>
  edit.toolName === "write_file" && edit.diff !== undefined && edit.diff.oldText == null;

/**
 * The file a completed edit call needs read from disk to place its patch, or
 * undefined when it needs none (pending, failed, new file) or cannot be placed
 * (relative path, diffs for several files).
 */
export function antigravityEditDiskPath(toolCall: AcpToolCallState): string | undefined {
  if (toolCall.status !== "completed") return undefined;
  const edit = readEditCall(toolCall);
  if (!edit?.path || createsFile(edit) || !isAbsolute(edit.path)) return undefined;
  return edit.path;
}

function readSnippetEdits(rawInput: Record<string, unknown>): SnippetEdit[] | undefined {
  const listed = Array.isArray(rawInput.Edits) ? rawInput.Edits : [rawInput];
  const edits: SnippetEdit[] = [];
  for (const entry of listed) {
    if (!isRecord(entry)) return undefined;
    const { Target: target, Replacement: replacement } = entry;
    // Without the old text there is nothing to diff against; an empty
    // replacement leaves nothing to find in the edited file.
    if (typeof target !== "string" || typeof replacement !== "string" || replacement === "") {
      return undefined;
    }
    edits.push({ target: toLf(target), replacement: toLf(replacement) });
  }
  return edits.length > 0 ? edits : undefined;
}

/** Index of the snippet's only occurrence, or undefined when it is missing or repeated. */
function uniqueIndex(text: string, snippet: string): number | undefined {
  const first = text.indexOf(snippet);
  if (first === -1 || text.indexOf(snippet, first + 1) !== -1) return undefined;
  return first;
}

/**
 * Rebuilds the pre-edit file from the edited one: every replacement must occur
 * exactly once and the touched spans must not overlap. Repeated or missing
 * replacements leave the edit unlocatable.
 */
function reconstructPreEditFile(after: string, edits: ReadonlyArray<SnippetEdit>) {
  const spans: Array<{ readonly start: number; readonly end: number; readonly target: string }> =
    [];
  for (const edit of edits) {
    const start = uniqueIndex(after, edit.replacement);
    if (start === undefined) return undefined;
    spans.push({ start, end: start + edit.replacement.length, target: edit.target });
  }
  spans.sort((left, right) => left.start - right.start);
  let before = "";
  let cursor = 0;
  for (const span of spans) {
    if (span.start < cursor) return undefined;
    before += after.slice(cursor, span.start) + span.target;
    cursor = span.end;
  }
  return before + after.slice(cursor);
}

function formatBoundedPatch(
  path: string,
  before: string | undefined,
  after: string,
): string | undefined {
  if ((before?.length ?? 0) > MAX_EDIT_FILE_CHARS || after.length > MAX_EDIT_FILE_CHARS) {
    return undefined;
  }
  const patch = structuredPatch(path, path, before ?? "", after, undefined, undefined, {
    context: 3,
    maxEditLength: MAX_EDIT_DISTANCE_LINES,
  });
  if (!patch || patch.hunks.length === 0) return undefined;
  const text = formatPatch(
    before === undefined ? { ...patch, oldFileName: "/dev/null" } : patch,
    FILE_HEADERS_ONLY,
  );
  return JSON.stringify(text).length <= MAX_PATCH_JSON_CHARS ? text : undefined;
}

/**
 * The line-numbered patch for a completed Antigravity edit, or undefined when
 * its position cannot be proven. Sources, in order:
 * - a `write_file` that creates its file starts at line 1;
 * - a diff whose `newText` equals the file on disk is the whole file;
 * - otherwise each `edit_file` replacement is found once in the file on disk
 *   and the pre-edit file is rebuilt around it.
 */
function antigravityEditPatch(edit: EditCall, current: string | undefined): string | undefined {
  const { path, diff } = edit;
  if (path === undefined) return undefined;
  if (createsFile(edit)) return formatBoundedPatch(path, undefined, toLf(edit.diff.newText));
  if (current === undefined) return undefined;
  const after = toLf(current);
  if (diff && typeof diff.oldText === "string" && toLf(diff.newText) === after) {
    return formatBoundedPatch(path, toLf(diff.oldText), after);
  }
  if (edit.toolName !== "edit_file") return undefined;
  const edits = readSnippetEdits(edit.rawInput);
  const before = edits ? reconstructPreEditFile(after, edits) : undefined;
  return before === undefined ? undefined : formatBoundedPatch(path, before, after);
}

function previewText(value: unknown): unknown {
  return typeof value === "string" && value.length > RAW_INPUT_TEXT_PREVIEW_CHARS
    ? `${value.slice(0, RAW_INPUT_TEXT_PREVIEW_CHARS)}…`
    : value;
}

function boundTextFields(record: Record<string, unknown>): Record<string, unknown> {
  const bounded = { ...record };
  for (const key of RAW_INPUT_TEXT_KEYS) {
    if (key in bounded) bounded[key] = previewText(bounded[key]);
  }
  return bounded;
}

function boundRawInput(rawInput: Record<string, unknown>): Record<string, unknown> {
  const bounded = boundTextFields(rawInput);
  if (Array.isArray(rawInput.Edits)) {
    bounded.Edits = rawInput.Edits.slice(0, RAW_INPUT_EDIT_PREVIEWS).map((entry) =>
      isRecord(entry) ? boundTextFields(entry) : entry,
    );
    if (rawInput.Edits.length > RAW_INPUT_EDIT_PREVIEWS) {
      bounded.omittedEdits = rawInput.Edits.length - RAW_INPUT_EDIT_PREVIEWS;
    }
  }
  return bounded;
}

/** Diff entries keep their path; the whole-file texts are replaced by the patch. */
function compactContent(content: unknown): unknown {
  if (!Array.isArray(content)) return content;
  return content.map((entry) =>
    isRecord(entry) && entry.type === "diff" && typeof entry.path === "string"
      ? { type: "diff", path: entry.path }
      : entry,
  );
}

/**
 * Bounds an Antigravity edit call's texts and, once it has completed, attaches
 * its patch as `data.unifiedDiff` or flags `data.diffUnavailable`. Pending and
 * failed calls get neither: a failed edit changed nothing, and before the edit
 * runs the disk cannot confirm where it lands. `current` is the file read at
 * {@link antigravityEditDiskPath}, if it asked for one.
 */
export function applyAntigravityEditDiff<T extends AcpToolCallState>(
  toolCall: T,
  current: string | undefined,
): T {
  const edit = readEditCall(toolCall);
  if (!edit) return toolCall;
  const data: Record<string, unknown> = {
    ...toolCall.data,
    rawInput: boundRawInput(edit.rawInput),
    ...(toolCall.data.content !== undefined
      ? { content: compactContent(toolCall.data.content) }
      : {}),
  };
  if (toolCall.status === "completed") {
    const patch = antigravityEditPatch(edit, current);
    if (patch === undefined) data.diffUnavailable = true;
    else data.unifiedDiff = patch;
  }
  return { ...toolCall, data };
}

/** {@link applyAntigravityEditDiff} after reading the file a completed edit needs. */
export const withAntigravityEditDiff = <T extends AcpToolCallState>(
  toolCall: T,
  readFile: ReadAntigravityEditedFile,
): Effect.Effect<T> => {
  const path = antigravityEditDiskPath(toolCall);
  return (path === undefined ? Effect.succeed(undefined) : readFile(path)).pipe(
    Effect.map((current) => applyAntigravityEditDiff(toolCall, current)),
  );
};
