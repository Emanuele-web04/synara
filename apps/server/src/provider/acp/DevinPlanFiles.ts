// FILE: DevinPlanFiles.ts
// Purpose: Extracts Devin's per-session plan file path from ACP session setup metadata
//   and reads the final plan markdown from that file when a turn completes.
// Layer: Provider ACP helper
// Exports: readDevinPlanFilePathFromSessionMeta, readDevinPlanFile, devinPlansDirForHome,
//   DEVIN_PLAN_FILE_META_KEY, DEVIN_PLAN_FILE_DEFAULT_MAX_BYTES and the read-result contract.
//
// Both the `_meta` value and the file path inside it are untrusted child-process output,
// so every path is validated before use and the file content is only ever read as text.

import { readFile, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import nodePath from "node:path";

import { isWindowsAbsolutePath } from "@synara/shared/path";
import { Effect } from "effect";

export const DEVIN_PLAN_FILE_META_KEY = "cognition.ai/planFilePath";
export const DEVIN_PLAN_FILE_DEFAULT_MAX_BYTES = 512 * 1024;

const DEVIN_PLAN_FILE_BASENAME_PATTERN = /^plan-.+\.md$/u;
const DEVIN_PLANS_DIRECTORY_NAME = "plans";

export type DevinPlanFileReadResult =
  | {
      readonly status: "ok";
      readonly planMarkdown: string;
      readonly filePath: string;
      readonly sizeBytes: number;
      readonly mtimeMs: number;
    }
  | { readonly status: "missing"; readonly filePath: string }
  | { readonly status: "empty"; readonly filePath: string }
  | { readonly status: "too-large"; readonly filePath: string; readonly sizeBytes: number }
  | { readonly status: "unreadable"; readonly filePath: string; readonly errorCode?: string }
  | { readonly status: "invalid-path"; readonly filePath: string };

export interface DevinPlanFileReadOptions {
  /** Byte cap for the plan file; non-positive or non-finite values fall back to the default. */
  readonly maxBytes?: number;
  /** Platform override for absolute-path validation; defaults to the host platform. */
  readonly platform?: NodeJS.Platform;
}

function isAbsoluteForPlatform(value: string, platform: NodeJS.Platform): boolean {
  if (platform === "win32") {
    return isWindowsAbsolutePath(value) || value.startsWith("/");
  }
  return value.startsWith("/");
}

function isValidDevinPlanFilePath(
  value: string,
  options: { readonly platform: NodeJS.Platform; readonly requirePlansDirectory: boolean },
): boolean {
  if (value.length === 0 || value.includes("\0")) return false;
  if (!isAbsoluteForPlatform(value, options.platform)) return false;
  const segments = value.split(/[\\/]+/u).filter((segment) => segment.length > 0);
  if (segments.some((segment) => segment === "." || segment === "..")) return false;
  const basename = segments.at(-1);
  if (basename === undefined || !DEVIN_PLAN_FILE_BASENAME_PATTERN.test(basename)) return false;
  if (options.requirePlansDirectory && segments.at(-2) !== DEVIN_PLANS_DIRECTORY_NAME) {
    return false;
  }
  return true;
}

/**
 * Reads the plan file path Devin reports in the `session/new` / `session/load`
 * response `_meta`. Returns undefined when the key is absent (older Devin
 * versions), malformed, or fails the plan-path shape check: absolute, inside a
 * `plans` directory (lenient on the prefix, which custom homes change), with a
 * `plan-*.md` basename.
 */
export function readDevinPlanFilePathFromSessionMeta(
  meta: unknown,
  options: { readonly platform?: NodeJS.Platform } = {},
): string | undefined {
  if (typeof meta !== "object" || meta === null || Array.isArray(meta)) return undefined;
  const value = (meta as Record<string, unknown>)[DEVIN_PLAN_FILE_META_KEY];
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return isValidDevinPlanFilePath(trimmed, {
    platform: options.platform ?? process.platform,
    requirePlansDirectory: true,
  })
    ? trimmed
    : undefined;
}

/** `<home>/.devin/plans` for the given home directory; documentation/testing helper. */
export function devinPlansDirForHome(homeDir: string = homedir()): string {
  return nodePath.join(homeDir, ".devin", "plans");
}

function readErrorResult(filePath: string, error: unknown): DevinPlanFileReadResult {
  const code =
    typeof error === "object" && error !== null && "code" in error
      ? (error as NodeJS.ErrnoException).code
      : undefined;
  if (code === "ENOENT" || code === "ENOTDIR") {
    return { status: "missing", filePath };
  }
  return { status: "unreadable", filePath, ...(code !== undefined ? { errorCode: code } : {}) };
}

async function readDevinPlanFileIo(
  filePath: string,
  maxBytes: number,
  platform: NodeJS.Platform,
): Promise<DevinPlanFileReadResult> {
  let stats;
  try {
    stats = await stat(filePath);
  } catch (error) {
    return readErrorResult(filePath, error);
  }
  if (!stats.isFile()) {
    return { status: "unreadable", filePath };
  }
  // The provider-supplied path is untrusted input: canonicalize it and
  // re-validate the resolved target so a symlinked `plans/plan-*.md` cannot
  // escape into arbitrary host files. Reading the resolved path (rather than
  // the lexical one) keeps validation and use on the same file.
  let resolvedPath: string;
  try {
    resolvedPath = await realpath(filePath);
  } catch (error) {
    return readErrorResult(filePath, error);
  }
  if (!isValidDevinPlanFilePath(resolvedPath, { platform, requirePlansDirectory: true })) {
    return { status: "invalid-path", filePath };
  }
  if (stats.size > maxBytes) {
    return { status: "too-large", filePath, sizeBytes: stats.size };
  }
  let raw: string;
  try {
    raw = await readFile(resolvedPath, "utf8");
  } catch (error) {
    return readErrorResult(filePath, error);
  }
  // The file can grow between stat and read; enforce the cap on what was read.
  const sizeBytes = Buffer.byteLength(raw, "utf8");
  if (sizeBytes > maxBytes) {
    return { status: "too-large", filePath, sizeBytes };
  }
  const planMarkdown = raw.trim();
  if (planMarkdown.length === 0) {
    return { status: "empty", filePath };
  }
  return { status: "ok", planMarkdown, filePath, sizeBytes, mtimeMs: stats.mtimeMs };
}

/**
 * Reads the final plan markdown from a Devin plan file. Never fails: every
 * outcome is a typed status. The path is validated before any I/O (absolute,
 * `plan-*.md` basename, no null bytes or dot segments), the content is capped
 * at `maxBytes` (default 512 KB) and returned trimmed, interior newlines intact.
 */
export function readDevinPlanFile(
  filePath: string,
  options: DevinPlanFileReadOptions = {},
): Effect.Effect<DevinPlanFileReadResult, never> {
  const maxBytes =
    typeof options.maxBytes === "number" &&
    Number.isFinite(options.maxBytes) &&
    options.maxBytes > 0
      ? Math.floor(options.maxBytes)
      : DEVIN_PLAN_FILE_DEFAULT_MAX_BYTES;
  if (
    typeof filePath !== "string" ||
    !isValidDevinPlanFilePath(filePath, {
      platform: options.platform ?? process.platform,
      requirePlansDirectory: false,
    })
  ) {
    return Effect.succeed({ status: "invalid-path", filePath: String(filePath) });
  }
  return Effect.tryPromise({
    try: () => readDevinPlanFileIo(filePath, maxBytes, options.platform ?? process.platform),
    catch: (error) => error,
  }).pipe(Effect.catch((error) => Effect.succeed(readErrorResult(filePath, error))));
}
