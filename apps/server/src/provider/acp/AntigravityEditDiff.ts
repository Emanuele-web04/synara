import { isAbsolute } from "node:path";
import { isPathInside } from "@synara/shared/pathContainment";
import { FILE_HEADERS_ONLY, formatPatch, structuredPatch } from "diff";
import { Effect, type FileSystem } from "effect";

import { readAuthorizedFileBytes } from "../../workspace/readAuthorizedFileBytes.ts";
import type { AcpToolCallState } from "./AcpRuntimeModel.ts";

const EDIT_TOOL_NAMES: ReadonlySet<string> = new Set(["edit_file", "write_file"]);
const MAX_EDIT_FILE_CHARS = 1024 * 1024;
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
  readonly path: string | undefined;
  readonly diff: AcpDiffEntry | undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const toLf = (text: string) => text.replaceAll("\r\n", "\n");

/** The path comes from agy, so read only files inside the session's folders, after resolving symlinks. */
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

const createsFile = (edit: EditCall): edit is EditCall & { readonly diff: AcpDiffEntry } =>
  edit.toolName === "write_file" && edit.diff !== undefined && edit.diff.oldText == null;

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
    if (typeof target !== "string" || typeof replacement !== "string" || replacement === "") {
      return undefined;
    }
    edits.push({ target: toLf(target), replacement: toLf(replacement) });
  }
  return edits.length > 0 ? edits : undefined;
}

function uniqueIndex(text: string, snippet: string): number | undefined {
  const first = text.indexOf(snippet);
  if (first === -1 || text.indexOf(snippet, first + 1) !== -1) return undefined;
  return first;
}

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

function compactContent(content: unknown): unknown {
  if (!Array.isArray(content)) return content;
  return content.map((entry) =>
    isRecord(entry) && entry.type === "diff" && typeof entry.path === "string"
      ? { type: "diff", path: entry.path }
      : entry,
  );
}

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

export const withAntigravityEditDiff = <T extends AcpToolCallState>(
  toolCall: T,
  readFile: ReadAntigravityEditedFile,
): Effect.Effect<T> => {
  const path = antigravityEditDiskPath(toolCall);
  return (path === undefined ? Effect.succeed(undefined) : readFile(path)).pipe(
    Effect.map((current) => applyAntigravityEditDiff(toolCall, current)),
  );
};
