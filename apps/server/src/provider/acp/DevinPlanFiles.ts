// FILE: DevinPlanFiles.ts
// Purpose: Extracts Devin's per-session plan file path from ACP session setup metadata
//   and reads the final plan markdown from that file when a turn completes.
// Layer: Provider ACP helper
// Exports: readDevinPlanFilePathFromSessionMeta, readDevinPlanFile, devinPlansDirForHome,
//   DEVIN_PLAN_FILE_META_KEY, DEVIN_PLAN_FILE_DEFAULT_MAX_BYTES and the read-result contract.
//
// Both the `_meta` value and the file path inside it are untrusted child-process output,
// so every path is validated before use and the file content is only ever read as text.

import { constants } from "node:fs";
import { open, realpath } from "node:fs/promises";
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

function isValidDevinPlanFilePath(value: string, platform: NodeJS.Platform): boolean {
  if (value.length === 0 || value.includes("\0")) return false;
  if (!isAbsoluteForPlatform(value, platform)) return false;
  const segments = (platform === "win32" ? value.split(/[\\/]+/u) : value.split("/")).filter(
    (segment) => segment.length > 0,
  );
  if (segments.some((segment) => segment === "." || segment === "..")) return false;
  const basename = segments.at(-1);
  if (basename === undefined || !DEVIN_PLAN_FILE_BASENAME_PATTERN.test(basename)) return false;
  return segments.at(-2) === DEVIN_PLANS_DIRECTORY_NAME;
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
  return isValidDevinPlanFilePath(trimmed, options.platform ?? process.platform)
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
  if (code === "EISDIR") return { status: "unreadable", filePath };
  return { status: "unreadable", filePath, ...(code !== undefined ? { errorCode: code } : {}) };
}

async function readDevinPlanFileIo(
  filePath: string,
  maxBytes: number,
  platform: NodeJS.Platform,
): Promise<DevinPlanFileReadResult> {
  // The provider-supplied path is untrusted input: canonicalize it and
  // re-validate the resolved target so a symlinked `plans/plan-*.md` cannot
  // escape into arbitrary host files. Reading the resolved path (rather than
  // the lexical one) keeps validation and use on the same file.
  const resolvedPath = await realpath(filePath);
  if (!isValidDevinPlanFilePath(resolvedPath, platform)) {
    return { status: "invalid-path", filePath };
  }
  const handle = await open(
    resolvedPath,
    constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
  );
  try {
    const stats = await handle.stat();
    if (!stats.isFile()) return { status: "unreadable", filePath };
    if (stats.size > maxBytes) return { status: "too-large", filePath, sizeBytes: stats.size };

    const chunks: Buffer[] = [];
    let sizeBytes = 0;
    // `end` is inclusive. Read one extra byte to detect growth past the cap.
    for await (const chunk of handle.createReadStream({
      start: 0,
      end: maxBytes,
      autoClose: false,
    })) {
      chunks.push(chunk);
      sizeBytes += chunk.length;
    }
    if (sizeBytes > maxBytes) return { status: "too-large", filePath, sizeBytes };
    const planMarkdown = Buffer.concat(chunks, sizeBytes).toString("utf8").trim();
    if (!planMarkdown) return { status: "empty", filePath };
    return { status: "ok", planMarkdown, filePath, sizeBytes, mtimeMs: stats.mtimeMs };
  } finally {
    await handle.close();
  }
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
  const platform = options.platform ?? process.platform;
  if (typeof filePath !== "string" || !isValidDevinPlanFilePath(filePath, platform)) {
    return Effect.succeed({ status: "invalid-path", filePath: String(filePath) });
  }
  return Effect.tryPromise({
    try: () => readDevinPlanFileIo(filePath, maxBytes, platform),
    catch: (error) => error,
  }).pipe(Effect.catch((error) => Effect.succeed(readErrorResult(filePath, error))));
}
