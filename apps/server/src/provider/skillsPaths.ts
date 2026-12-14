// FILE: skillsPaths.ts
// Purpose: Path validation, writable-root resolution, and the typed error shared by
//          the Synara skill manager filesystem operations.
// Layer: Server provider helper
// Exports: SkillOperationError, isSkillOperationError, parseSkillRelativePath,
//          resolveSkillRoot, resolveSkillTarget, skillTrashRoot, skillTrashEntryName

import { randomUUID } from "node:crypto";
import * as fs from "node:fs/promises";
import * as nodePath from "node:path";

import type { SkillScope, SkillTarget } from "@synara/contracts";
import { supportsPosixPermissions } from "@synara/shared/filesystemPlatform";
import {
  prepareRealPathForWriteWithinRoot,
  resolveRealPathForCreateWithinRoot,
} from "../workspace/realPathContainment.ts";

export const SKILL_FILE_NAME = "SKILL.md";
export const SKILL_MAX_RELATIVE_PATH_LENGTH = 512;
export const SKILL_MAX_ABSOLUTE_PATH_LENGTH = 4_096;

export type SkillOperationErrorCode =
  | "NOT_FOUND"
  | "FORBIDDEN"
  | "CONFLICT"
  | "TOO_LARGE"
  | "INVALID"
  | "IO";

// Plain Error subclass on purpose: the manager module is promise-based and must stay
// outside the Effect error channel. The RPC layer maps `code` onto its own taxonomy.
export class SkillOperationError extends Error {
  readonly code: SkillOperationErrorCode;
  readonly path: string | undefined;
  readonly detail: string | undefined;

  constructor(
    code: SkillOperationErrorCode,
    message: string,
    options: { readonly path?: string; readonly detail?: string; readonly cause?: unknown } = {},
  ) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = "SkillOperationError";
    this.code = code;
    this.path = options.path;
    this.detail = options.detail;
  }
}

export function isSkillOperationError(value: unknown): value is SkillOperationError {
  return value instanceof SkillOperationError;
}

export async function requireRegisteredSkillWorkspace(
  cwd: string,
  registeredRoots: readonly string[],
): Promise<string> {
  const requested = requireAbsolutePath(cwd, "Project directory");
  const realCwd = await fs.realpath(requested).catch(() => null);
  if (realCwd !== null && (await fs.stat(realCwd).catch(() => null))?.isDirectory()) {
    const roots = await Promise.all(
      [...new Set(registeredRoots)].map((root) => fs.realpath(root).catch(() => null)),
    );
    if (roots.some((root) => root !== null && nodePath.relative(root, realCwd) === "")) {
      return realCwd;
    }
  }
  throw new SkillOperationError("FORBIDDEN", "Select a registered project workspace for skills.");
}

/** Resolves a skills or trash directory without following links outside its owning folder. */
export async function resolveOwnedSkillDirectory(input: {
  readonly owner: string;
  readonly directory: string;
  readonly create?: boolean;
}): Promise<string> {
  try {
    const resolved = input.create
      ? await prepareRealPathForWriteWithinRoot(
          input.owner,
          nodePath.join(input.directory, `.prepare-${randomUUID()}`),
          { directoryMode: 0o700 },
        )
      : await resolveRealPathForCreateWithinRoot(input.owner, input.directory);
    if (resolved !== null) return input.create ? nodePath.dirname(resolved) : resolved;
  } catch (cause) {
    throw new SkillOperationError(
      "FORBIDDEN",
      "Skill directory cannot be resolved in its owning folder",
      {
        path: input.directory,
        cause,
      },
    );
  }
  throw new SkillOperationError("FORBIDDEN", "Skill directory escapes its owning folder", {
    path: input.directory,
  });
}

export async function validateProjectSkillRoot(cwd: string): Promise<void> {
  await resolveOwnedSkillDirectory({
    owner: cwd,
    directory: nodePath.join(cwd, ".synara", "skills"),
  });
}

const WINDOWS_DRIVE_PATTERN = /^[a-zA-Z]:/u;
const WINDOWS_RESERVED_NAME_PATTERN = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/iu;

function hasControlCharacters(value: string): boolean {
  for (const character of value) {
    const code = character.codePointAt(0) ?? 0;
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

export interface SkillRootInput {
  readonly baseDir: string;
  readonly homeDir: string;
  readonly target: SkillTarget;
  /** Canonical project directory supplied by the RPC layer; overrides `target.cwd`. */
  readonly cwd?: string;
}

export interface ResolvedSkillRoot {
  readonly scope: SkillScope;
  /** Lexical, absolute skills root. Global: `{baseDir}/skills`; project: `{cwd}/.synara/skills`. */
  readonly root: string;
  /** Validated project directory; `undefined` for global scope. */
  readonly cwd: string | undefined;
}

export interface ResolvedSkillTarget extends ResolvedSkillRoot {
  readonly segments: ReadonlyArray<string>;
  /** Normalized relative path using the platform separator. */
  readonly relativePath: string;
  /** Lexical skill folder (`root` + `segments`). */
  readonly directory: string;
}

function requireAbsolutePath(value: string, label: string): string {
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > SKILL_MAX_ABSOLUTE_PATH_LENGTH) {
    throw new SkillOperationError("INVALID", `${label} must be a non-empty absolute path`, {
      detail: label,
    });
  }
  if (!nodePath.isAbsolute(trimmed)) {
    throw new SkillOperationError("INVALID", `${label} must be an absolute path`, {
      path: trimmed,
    });
  }
  if (WINDOWS_DRIVE_PATTERN.test(trimmed) && supportsPosixPermissions()) {
    throw new SkillOperationError("INVALID", `${label} must be a local absolute path`, {
      path: trimmed,
    });
  }
  return trimmed;
}

/**
 * Validates a skill folder path taken from the renderer. Rejects absolute paths,
 * drive/UNC prefixes, NUL/control characters, empty/`.`/`..` segments, trailing
 * separators, alternate data streams, and overlong input.
 */
export function parseSkillRelativePath(relativePath: string): {
  readonly segments: ReadonlyArray<string>;
  readonly relativePath: string;
} {
  if (typeof relativePath !== "string" || relativePath.length === 0) {
    throw new SkillOperationError("INVALID", "Skill path is required");
  }
  if (relativePath !== relativePath.trim()) {
    throw new SkillOperationError("INVALID", "Skill path must not start or end with whitespace", {
      path: relativePath,
    });
  }
  if (relativePath.length > SKILL_MAX_RELATIVE_PATH_LENGTH) {
    throw new SkillOperationError(
      "INVALID",
      `Skill path must be at most ${SKILL_MAX_RELATIVE_PATH_LENGTH} characters`,
      { path: relativePath },
    );
  }
  if (hasControlCharacters(relativePath)) {
    throw new SkillOperationError("INVALID", "Skill path must not contain control characters", {
      path: relativePath,
    });
  }
  if (relativePath.startsWith("/") || relativePath.startsWith("\\")) {
    throw new SkillOperationError("INVALID", "Skill path must be relative", { path: relativePath });
  }
  if (WINDOWS_DRIVE_PATTERN.test(relativePath) || relativePath.startsWith("\\\\")) {
    throw new SkillOperationError("INVALID", "Skill path must not use a drive or UNC prefix", {
      path: relativePath,
    });
  }

  const segments = relativePath.split(supportsPosixPermissions() ? /\//u : /[\\/]/u);
  if (segments.length > 2) {
    throw new SkillOperationError(
      "INVALID",
      "Skill folders may be at most two levels below their root",
      { path: relativePath },
    );
  }
  for (const segment of segments) {
    if (segment.length === 0) {
      throw new SkillOperationError("INVALID", "Skill path must not contain empty segments", {
        path: relativePath,
      });
    }
    if (segment === "." || segment === "..") {
      throw new SkillOperationError("INVALID", "Skill path must not contain dot segments", {
        path: relativePath,
      });
    }
    if (segment.includes(":")) {
      throw new SkillOperationError("INVALID", "Skill path segments must not contain colons", {
        path: relativePath,
      });
    }
    if (supportsPosixPermissions() && segment.includes("\\")) {
      throw new SkillOperationError("INVALID", "Skill path must use forward slashes", {
        path: relativePath,
      });
    }
    if (segment.endsWith(".") || segment.endsWith(" ")) {
      throw new SkillOperationError(
        "INVALID",
        "Skill path segments must not end with a dot or space",
        { path: relativePath },
      );
    }
    if (WINDOWS_RESERVED_NAME_PATTERN.test(segment)) {
      throw new SkillOperationError("INVALID", "Skill path uses a reserved filename", {
        path: relativePath,
      });
    }
  }

  return { segments, relativePath: segments.join(nodePath.sep) };
}

export function assertSeparateProjectSkills(homeDir: string, baseDir: string, cwd: string) {
  if (
    !nodePath.relative(homeDir, cwd) ||
    !nodePath.relative(baseDir, nodePath.join(cwd, ".synara"))
  )
    throw new SkillOperationError(
      "INVALID",
      "The global skills directory cannot be used as a project.",
    );
}

/**
 * Resolves the only two writable skill roots. Every provider-native folder is
 * read-only by construction because no target can point at it.
 */
export function resolveSkillRoot(input: SkillRootInput): ResolvedSkillRoot {
  const baseDir = requireAbsolutePath(input.baseDir, "Synara base directory");
  requireAbsolutePath(input.homeDir, "Home directory");

  if (input.target.scope === "global") {
    return { scope: "global", root: nodePath.join(baseDir, "skills"), cwd: undefined };
  }

  const cwd = (input.cwd ?? input.target.cwd ?? "").trim();
  if (cwd.length === 0) {
    throw new SkillOperationError("INVALID", "Project scope requires a workspace directory");
  }
  requireAbsolutePath(cwd, "Project directory");
  const segments = new Set(cwd.split(/[\\/]/u).filter((segment) => segment.length > 0));
  if (segments.has("..") || segments.has(".")) {
    throw new SkillOperationError("INVALID", "Project directory must be canonical", { path: cwd });
  }
  assertSeparateProjectSkills(input.homeDir, baseDir, cwd);
  return { scope: "project", root: nodePath.join(cwd, ".synara", "skills"), cwd };
}

export function resolveSkillTarget(input: SkillRootInput): ResolvedSkillTarget {
  const resolvedRoot = resolveSkillRoot(input);
  const parsed = parseSkillRelativePath(input.target.relativePath);
  return {
    ...resolvedRoot,
    segments: parsed.segments,
    relativePath: parsed.relativePath,
    directory: nodePath.join(resolvedRoot.root, parsed.relativePath),
  };
}

/** App-managed trash root; the manager always moves entries here instead of deleting. */
export function skillTrashRoot(input: {
  readonly baseDir: string;
  readonly scope: SkillScope;
  readonly cwd?: string | undefined;
}): string {
  if (input.scope === "global") {
    return nodePath.join(
      requireAbsolutePath(input.baseDir, "Synara base directory"),
      "trash",
      "skills",
    );
  }
  const cwd = (input.cwd ?? "").trim();
  if (cwd.length === 0) {
    throw new SkillOperationError("INVALID", "Project scope requires a workspace directory");
  }
  return nodePath.join(requireAbsolutePath(cwd, "Project directory"), ".synara", "trash", "skills");
}

/** Sortable, filesystem-safe UTC stamp, e.g. `2026-12-07T08-11-12-345Z`. */
export function skillTrashEntryName(now: Date = new Date()): string {
  return `${now.toISOString().replace(/[:.]/gu, "-")}-${randomUUID()}`;
}
