// FILE: skillsManager.ts
// Purpose: Safe filesystem operations for the Synara skill manager: read, write,
//          create, delete (move to app-managed trash), copy, and import of skill
//          folders. Only `{baseDir}/skills` and `{cwd}/.synara/skills` are writable;
//          every provider-native folder stays read-only.
// Layer: Server provider helper
// Exports: SkillOperationError, readSkillAtPath, writeSkill, createSkill, deleteSkill,
//          importSkill

import { createHash, randomUUID } from "node:crypto";
import { constants as fsConstants, type Stats } from "node:fs";
import * as fs from "node:fs/promises";
import * as nodePath from "node:path";

import {
  SKILL_NAME_MAX_LENGTH,
  SKILL_FILE_MAX_BYTES,
  SKILL_IMPORT_MAX_BYTES,
  SkillNamePattern,
  SKILL_IMPORT_MAX_DEPTH,
  SKILL_IMPORT_MAX_FILES,
  SkillTrashItem,
  type SkillTrashResult,
  type SkillCreateResult,
  type SkillDeleteResult,
  type SkillImportResult,
  type SkillLinkState,
  type SkillReadResult,
  type SkillScope,
  type SkillTarget,
  type SkillWriteResult,
} from "@synara/contracts";
import { Effect, Schema } from "effect";
import { supportsPosixPermissions } from "@synara/shared/filesystemPlatform";

import { createFileStringExclusively, writeFileStringAtomically } from "../atomicWrite.ts";
import {
  isContainedPath,
  prepareRealPathForWriteWithinRoot,
  resolveRealPathWithinRoot,
} from "../workspace/realPathContainment.ts";
import {
  parseSkillRelativePath,
  isSkillOperationError,
  resolveOwnedSkillDirectory,
  resolveSkillTarget,
  SKILL_FILE_NAME,
  skillTrashEntryName,
  skillTrashRoot,
  SkillOperationError,
  type ResolvedSkillRoot,
  type ResolvedSkillTarget,
} from "./skillsPaths.ts";
import {
  SKILL_STAGE_PREFIX,
  skipSkillDirectory,
  collectSkillRoots,
  parseSkillFrontmatter,
  skillRootWritable,
} from "./skillsCatalog.ts";

export { SkillOperationError } from "./skillsPaths.ts";

const READ_FILE_FLAGS =
  fsConstants.O_RDONLY |
  (supportsPosixPermissions() ? fsConstants.O_NOFOLLOW | fsConstants.O_NONBLOCK : 0);
const TRASH_MANIFEST_FILE_NAME = "manifest.json";

const SKIPPED_DIRECTORY_NAMES = new Set([
  ".git",
  ".hg",
  ".svn",
  "node_modules",
  ".trash",
  "__MACOSX",
]);
const SKIPPED_FILE_NAMES = new Set([".DS_Store"]);
const MAX_REPORTED_WARNINGS = 20;

export type SkillChangeListener = () => void | Promise<void>;

export interface SkillOperationInput {
  readonly baseDir: string;
  readonly homeDir: string;
  readonly target: SkillTarget;
  /** Canonical project directory; overrides `target.cwd` when both are present. */
  readonly cwd?: string;
}

export interface SkillMutationInput extends SkillOperationInput {
  /** Cache invalidation hook; runs after the mutation is durably committed. */
  readonly onChanged?: SkillChangeListener;
}

export interface SkillWriteOperationInput extends SkillMutationInput {
  readonly contents: string;
  readonly expectedVersion?: string;
}

export interface SkillCreateOperationInput extends SkillMutationInput {
  readonly contents: string;
}

export interface SkillDeleteOperationInput extends SkillMutationInput {
  readonly expectedVersion?: string;
}

export interface SkillImportOperationInput extends SkillMutationInput {
  readonly sourcePath: string;
  readonly overwrite?: boolean;
}

// ── Shared helpers ───────────────────────────────────────────────────

const runEffect = <A>(effect: Effect.Effect<A, unknown>): Promise<A> => Effect.runPromise(effect);
const skillCommitTails = new Map<string, Promise<void>>();

async function withSkillCommit<A>(directory: string, commit: () => Promise<A>): Promise<A> {
  // Treat aliases on case-insensitive filesystems as one write target.
  const key = directory.toLowerCase();
  const previous = skillCommitTails.get(key);
  const { promise: current, resolve: release } = Promise.withResolvers<void>();
  skillCommitTails.set(key, current);
  await previous;
  try {
    return await commit();
  } finally {
    release();
    if (skillCommitTails.get(key) === current) skillCommitTails.delete(key);
  }
}

function hasErrno(cause: unknown, ...codes: ReadonlyArray<string>): boolean {
  const code = (cause as NodeJS.ErrnoException | null)?.code;
  return typeof code === "string" && codes.includes(code);
}

function mapFsError(cause: unknown, context: string, fallback: SkillOperationError["code"] = "IO") {
  if (isSkillOperationError(cause)) return cause;
  if (hasErrno(cause, "ENOENT", "ENOTDIR")) {
    return new SkillOperationError("NOT_FOUND", `${context} does not exist`, { cause });
  }
  if (hasErrno(cause, "EACCES", "EPERM", "EROFS", "ELOOP")) {
    return new SkillOperationError("FORBIDDEN", `${context} is not accessible`, { cause });
  }
  if (hasErrno(cause, "EEXIST", "ENOTEMPTY", "EISDIR")) {
    return new SkillOperationError("CONFLICT", `${context} conflicts with an existing entry`, {
      cause,
    });
  }
  if (hasErrno(cause, "EFBIG", "ENOSPC", "ENAMETOOLONG")) {
    return new SkillOperationError("TOO_LARGE", `${context} is too large`, { cause });
  }
  return new SkillOperationError(
    fallback,
    `${context} failed: ${cause instanceof Error ? cause.message : String(cause)}`,
    { cause },
  );
}

async function lstatOrNull(entryPath: string): Promise<Stats | null> {
  try {
    return await fs.lstat(entryPath);
  } catch (cause) {
    if (hasErrno(cause, "ENOENT", "ENOTDIR")) return null;
    throw mapFsError(cause, `Path ${entryPath}`);
  }
}

async function statOrNull(entryPath: string): Promise<Stats | null> {
  try {
    return await fs.stat(entryPath);
  } catch (cause) {
    if (hasErrno(cause, "ENOENT", "ENOTDIR")) return null;
    throw mapFsError(cause, `Path ${entryPath}`);
  }
}

function versionOfBytes(bytes: Uint8Array): string {
  return `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
}

function assertContentsSize(contents: string): Uint8Array {
  const bytes = Buffer.from(contents, "utf8");
  if (bytes.byteLength > SKILL_FILE_MAX_BYTES) {
    throw new SkillOperationError(
      "TOO_LARGE",
      `${SKILL_FILE_NAME} must be at most ${SKILL_FILE_MAX_BYTES} bytes`,
    );
  }
  return bytes;
}

/** New and edited skills must keep the two fields every provider uses to list them. */
function assertWritableSkillMarkdown(contents: string): void {
  const frontmatter = parseSkillFrontmatter(contents);
  const name = frontmatter["name"];
  const description = frontmatter["description"];
  if (typeof name !== "string" || name.trim().length === 0) {
    throw new SkillOperationError("INVALID", "SKILL.md frontmatter needs a name");
  }
  if (name.trim().length > SKILL_NAME_MAX_LENGTH)
    throw new SkillOperationError("INVALID", "Skill names cannot exceed 256 characters");
  if (typeof description !== "string" || description.trim().length === 0) {
    throw new SkillOperationError("INVALID", "SKILL.md frontmatter needs a description");
  }
}

/** Canonical root, or a typed error when it is missing or not a directory. */
async function requireRealRoot(root: string, workspaceRoot?: string): Promise<string> {
  let realRoot: string;
  try {
    await assertNoSymlinkedComponents(workspaceRoot ?? nodePath.dirname(root), root);
    const confinedRoot =
      workspaceRoot === undefined
        ? root
        : await resolveOwnedSkillDirectory({ owner: workspaceRoot, directory: root });
    realRoot = await fs.realpath(confinedRoot);
    if (
      workspaceRoot !== undefined &&
      !isContainedPath(await fs.realpath(workspaceRoot), realRoot)
    ) {
      throw new SkillOperationError("FORBIDDEN", "Skills root escapes the project workspace", {
        path: root,
      });
    }
  } catch (cause) {
    throw mapFsError(cause, `Skills root ${root}`, "NOT_FOUND");
  }
  const stat = await statOrNull(realRoot);
  if (stat === null || !stat.isDirectory()) {
    throw new SkillOperationError("NOT_FOUND", `Skills root is not a directory: ${root}`, {
      path: root,
    });
  }
  return realRoot;
}

async function assertSkillRootUnchanged(
  target: ResolvedSkillRoot,
  realRoot: string,
): Promise<void> {
  if ((await requireRealRoot(target.root, target.cwd)) !== realRoot) {
    throw new SkillOperationError("CONFLICT", "Skills root changed during the operation", {
      path: target.root,
    });
  }
}

/**
 * Rejects a symlink at any component below the root. The root itself may be a
 * symlink (dotfile-managed homes), because the root defines write authority.
 */
async function assertNoSymlinkedComponents(
  realRoot: string,
  absolutePath: string,
  options: { readonly allowMissing?: boolean } = {},
): Promise<void> {
  const relative = nodePath.relative(realRoot, absolutePath);
  if (relative === "") return;
  if (
    relative === ".." ||
    relative.startsWith(`..${nodePath.sep}`) ||
    nodePath.isAbsolute(relative)
  ) {
    throw new SkillOperationError("FORBIDDEN", "Path escapes the skills root", {
      path: absolutePath,
    });
  }
  let current = realRoot;
  for (const segment of relative.split(nodePath.sep)) {
    current = nodePath.join(current, segment);
    const stat = await lstatOrNull(current);
    if (stat === null) {
      if (options.allowMissing === true) return;
      throw new SkillOperationError("NOT_FOUND", `Path is missing: ${current}`, { path: current });
    }
    if (stat.isSymbolicLink()) {
      throw new SkillOperationError("FORBIDDEN", `Refusing to follow a symlink: ${current}`, {
        path: current,
      });
    }
  }
}

async function readBoundedFile(
  filePath: string,
  maxBytes: number,
  context: string,
): Promise<Buffer> {
  let handle: fs.FileHandle;
  try {
    handle = await fs.open(filePath, READ_FILE_FLAGS);
  } catch (cause) {
    throw mapFsError(cause, context);
  }
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) {
      throw new SkillOperationError("INVALID", `${context} is not a regular file`, {
        path: filePath,
      });
    }
    const checkSize = (size: number) => {
      if (size > maxBytes) {
        throw new SkillOperationError("TOO_LARGE", `${context} is larger than ${maxBytes} bytes`, {
          path: filePath,
        });
      }
    };
    checkSize(stat.size);
    const chunks: Buffer[] = [];
    let total = 0;
    let chunkSize = stat.size > 0 ? Math.min(stat.size, 64 * 1024) : 64 * 1024;
    while (true) {
      const chunk = Buffer.alloc(Math.max(1, Math.min(chunkSize, maxBytes + 1 - total)));
      let bytesRead: number;
      try {
        ({ bytesRead } = await handle.read(chunk, 0, chunk.length, null));
      } catch (cause) {
        throw mapFsError(cause, context);
      }
      if (bytesRead === 0) break;
      total += bytesRead;
      checkSize(total);
      chunks.push(chunk.subarray(0, bytesRead));
      chunkSize = 64 * 1024;
    }
    return Buffer.concat(chunks, total);
  } finally {
    await handle.close().catch(() => undefined);
  }
}

type SkillVersionLookup =
  | { readonly kind: "found"; readonly version: string }
  | { readonly kind: "missing" }
  | { readonly kind: "outside" };

async function lookupSkillVersion(
  realRoot: string,
  directory: string,
): Promise<SkillVersionLookup> {
  const skillFile = nodePath.join(directory, SKILL_FILE_NAME);
  let realFile: string | null;
  try {
    realFile = await resolveRealPathWithinRoot(realRoot, skillFile);
  } catch (cause) {
    if (hasErrno(cause, "ENOENT", "ENOTDIR")) return { kind: "missing" };
    throw mapFsError(cause, `Skill file ${skillFile}`);
  }
  if (realFile === null) return { kind: "outside" };
  const bytes = await readBoundedFile(realFile, SKILL_FILE_MAX_BYTES, `Skill file ${skillFile}`);
  return { kind: "found", version: versionOfBytes(bytes) };
}

async function notifyChanged(listener: SkillChangeListener | undefined): Promise<void> {
  if (listener === undefined) return;
  try {
    await listener();
  } catch {
    // A committed mutation must not be reported as failed because cache
    // invalidation threw; the catalog also expires on its own TTL.
  }
}

async function ensureRootDirectory(target: ResolvedSkillRoot): Promise<string> {
  const { cwd, root } = target;
  try {
    await assertNoSymlinkedComponents(cwd ?? nodePath.dirname(root), root, { allowMissing: true });
    if (cwd === undefined) {
      await fs.mkdir(root, { recursive: true, mode: 0o700 });
    } else {
      await resolveOwnedSkillDirectory({ owner: cwd, directory: root, create: true });
    }
  } catch (cause) {
    throw mapFsError(cause, `Skills root ${root}`);
  }
  return requireRealRoot(root, cwd);
}

/**
 * Moves a skill folder (or a bare symlink) into the app-managed trash and writes
 * a manifest beside it. The moved entry keeps its own name so a restore can put
 * it back; the manifest never lands inside a symlinked target.
 */
async function moveEntryToTrash(input: {
  readonly baseDir: string;
  readonly scope: SkillScope;
  readonly cwd?: string | undefined;
  readonly entryPath: string;
  readonly relativePath: string;
  readonly version?: string | undefined;
  readonly deletedAt: string;
}): Promise<{ entryDirectory: string; movedPath: string }> {
  const trashRoot = skillTrashRoot({
    baseDir: input.baseDir,
    scope: input.scope,
    ...(input.cwd === undefined ? {} : { cwd: input.cwd }),
  });
  const trashOwner = input.scope === "global" ? input.baseDir : input.cwd;
  if (!trashOwner) {
    throw new SkillOperationError("FORBIDDEN", "Trash directory has no owning folder", {
      path: trashRoot,
    });
  }
  await assertNoSymlinkedComponents(trashOwner, trashRoot, { allowMissing: true });
  const realTrashRoot = await resolveOwnedSkillDirectory({
    owner: trashOwner,
    directory: trashRoot,
    create: true,
  });

  const entryDirectory = nodePath.join(realTrashRoot, skillTrashEntryName());
  await fs.mkdir(entryDirectory, { mode: 0o700 }).catch((cause: unknown) => {
    throw mapFsError(cause, `Trash entry ${entryDirectory}`);
  });
  const entryName = nodePath.basename(input.entryPath);
  const movedName = entryName === TRASH_MANIFEST_FILE_NAME ? "skill" : entryName;
  const movedPath = nodePath.join(entryDirectory, movedName);
  const manifestPath = nodePath.join(entryDirectory, TRASH_MANIFEST_FILE_NAME);
  const discardEmptyEntry = async () => {
    await fs.unlink(manifestPath).catch(() => undefined);
    await fs.rmdir(entryDirectory).catch(() => undefined);
  };

  // Write the manifest before the move. A failed manifest must not leave the
  // skill already gone from its root with the caller seeing an error.
  const manifest = {
    scope: input.scope,
    relativePath: input.relativePath,
    version: input.version ?? null,
    deletedAt: input.deletedAt,
  };
  try {
    await fs.writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, {
      flag: "wx",
      mode: 0o600,
    });
  } catch (cause) {
    if (!hasErrno(cause, "EEXIST")) await discardEmptyEntry();
    throw mapFsError(cause, `Trash manifest in ${entryDirectory}`);
  }

  try {
    await fs.rename(input.entryPath, movedPath);
  } catch (cause) {
    // An uncertain filesystem failure must preserve a manifest if the move did land.
    if ((await lstatOrNull(movedPath).catch(() => undefined)) === null) {
      await discardEmptyEntry();
    }
    if (hasErrno(cause, "EXDEV")) {
      throw new SkillOperationError("IO", "Skill trash must live on the same filesystem", {
        cause,
        path: input.entryPath,
      });
    }
    throw mapFsError(cause, `Move of ${input.entryPath} to trash`);
  }
  return { entryDirectory, movedPath };
}

/**
 * The contract's name rule, enforced before any filesystem effect. Only writers
 * that create a skill folder call this: discovery still lists and reads skills
 * from foreign roots, whose names the manager does not own.
 *
 * Only the last segment is checked, deliberately. Skills may sit one namespace
 * deep (`<root>/skills-sh/find-skills`), and that leading segment is a grouping
 * label the caller chooses, not a skill name; a target like `my-team/my-skill`
 * therefore creates the `my-team` directory the caller asked for.
 *
 * Windows device names (`con`, `prn`, `aux`, `nul`, `com1`-`com9`, `lpt1`-`lpt9`)
 * are refused for every written segment by parseSkillRelativePath, not here: that
 * is a filesystem constraint on the path, so it belongs to the parser that already
 * walks the segments, and a second copy of the rule is how the two would drift.
 */
function assertValidSkillName(relativePath: string): void {
  const name = relativePath.split(supportsPosixPermissions() ? /\//u : /[\\/]/u).at(-1) ?? "";
  if (SkillNamePattern.test(name)) return;
  throw new SkillOperationError(
    "INVALID",
    `Skill name "${name}" must use lowercase letters, numbers, and dashes`,
    { path: relativePath },
  );
}

// ── Read ─────────────────────────────────────────────────────────────

export interface SkillReadAtPathInput {
  readonly baseDir: string;
  readonly homeDir: string;
  readonly cwd?: string | null;
  readonly path: string;
  readonly claudeConfigDir?: string | undefined;
  readonly codexHomePath?: string | null;
  readonly piAgentDir?: string | null;
  readonly ompAgentDir?: string | null;
}

/**
 * Read a SKILL.md by absolute path after matching it against the inventoried
 * roots. Reads may follow a provider symlink; writes never use this path.
 */
export async function readSkillAtPath(input: SkillReadAtPathInput): Promise<SkillReadResult> {
  if (!nodePath.isAbsolute(input.path) || input.path.includes("\0")) {
    throw new SkillOperationError("INVALID", "Expected an absolute skill path");
  }
  const lexicalPath = nodePath.resolve(input.path);
  if (!lexicalPath.toLowerCase().endsWith(".md")) {
    throw new SkillOperationError("INVALID", "Only markdown skill files can be read", {
      path: lexicalPath,
    });
  }
  const roots = await collectSkillRoots({
    cwd: input.cwd ?? null,
    homeDir: input.homeDir,
    synaraBaseDir: input.baseDir,
    ...(input.claudeConfigDir ? { claudeConfigDir: input.claudeConfigDir } : {}),
    ...(input.codexHomePath ? { codexHomePath: input.codexHomePath } : {}),
    ...(input.piAgentDir ? { piAgentDir: input.piAgentDir } : {}),
    ...(input.ompAgentDir ? { ompAgentDir: input.ompAgentDir } : {}),
  });
  const matchingRoot = roots.find((root) => isContainedPath(root.path, lexicalPath));
  if (!matchingRoot) {
    throw new SkillOperationError("FORBIDDEN", "Skill file is outside the known skill folders", {
      path: lexicalPath,
    });
  }

  const fileStat = await lstatOrNull(lexicalPath);
  if (fileStat === null) {
    throw new SkillOperationError("NOT_FOUND", `${SKILL_FILE_NAME} not found`, {
      path: lexicalPath,
    });
  }
  const realFile = await fs.realpath(lexicalPath).catch((cause) => {
    throw mapFsError(cause, `Skill file ${lexicalPath}`, "NOT_FOUND");
  });
  // The catalog includes ancestor projects. Check each project root against
  // its own workspace, not the subdirectory from which discovery started.
  const owner =
    matchingRoot.scope === "project"
      ? nodePath.dirname(nodePath.dirname(matchingRoot.path))
      : undefined;
  const realRoot = await requireRealRoot(matchingRoot.path, owner);
  if (!isContainedPath(realRoot, realFile) || !realFile.toLowerCase().endsWith(".md")) {
    throw new SkillOperationError("FORBIDDEN", "Expected a Markdown file inside the skills root", {
      path: lexicalPath,
    });
  }
  const realStat = await statOrNull(realFile);
  if (realStat === null || !realStat.isFile()) {
    throw new SkillOperationError("NOT_FOUND", `${SKILL_FILE_NAME} is not a regular file`, {
      path: lexicalPath,
    });
  }
  const bytes = await readBoundedFile(realFile, SKILL_FILE_MAX_BYTES, `Skill file ${lexicalPath}`);
  const directory = nodePath.dirname(lexicalPath);
  const directoryStat = await lstatOrNull(directory);
  const link: SkillLinkState =
    fileStat.isSymbolicLink() || directoryStat?.isSymbolicLink() === true ? "symlink" : "real";
  const rootWritable = skillRootWritable(matchingRoot, input.cwd);
  return {
    path: lexicalPath,
    directory,
    realPath: realFile,
    contents: bytes.toString("utf8"),
    version: versionOfBytes(bytes),
    link,
    writable: rootWritable && link === "real",
    sizeBytes: bytes.byteLength,
    modifiedAt: realStat.mtime.toISOString(),
  };
}

// ── Write ────────────────────────────────────────────────────────────

export async function writeSkill(input: SkillWriteOperationInput): Promise<SkillWriteResult> {
  const target = resolveSkillTarget(input);
  const realRoot = await requireRealRoot(target.root, target.cwd);
  const directory = nodePath.join(realRoot, ...target.segments);
  const skillFile = nodePath.join(directory, SKILL_FILE_NAME);

  const directoryStat = await lstatOrNull(directory);
  if (directoryStat === null) {
    throw new SkillOperationError("NOT_FOUND", `Skill folder not found: ${target.relativePath}`, {
      path: directory,
    });
  }
  if (directoryStat.isSymbolicLink()) {
    throw new SkillOperationError(
      "FORBIDDEN",
      "Refusing to write through a symlinked skill folder",
      {
        path: directory,
      },
    );
  }
  await assertNoSymlinkedComponents(realRoot, directory);

  const fileStat = await lstatOrNull(skillFile);
  if (fileStat === null) {
    throw new SkillOperationError("NOT_FOUND", `${SKILL_FILE_NAME} not found`, { path: skillFile });
  }
  if (fileStat.isSymbolicLink()) {
    throw new SkillOperationError("FORBIDDEN", "Refusing to write through a symlinked SKILL.md", {
      path: skillFile,
    });
  }

  const bytes = assertContentsSize(input.contents);
  let realFile: string | null;
  try {
    realFile = await resolveRealPathWithinRoot(realRoot, skillFile);
  } catch (cause) {
    throw mapFsError(cause, `Skill file ${skillFile}`);
  }
  if (realFile === null) {
    throw new SkillOperationError("FORBIDDEN", "Skill file resolves outside the skills root", {
      path: skillFile,
    });
  }
  const currentBytes = await readBoundedFile(
    realFile,
    SKILL_FILE_MAX_BYTES,
    `Skill file ${skillFile}`,
  );
  const currentVersion = versionOfBytes(currentBytes);
  if (input.expectedVersion !== undefined && input.expectedVersion !== currentVersion) {
    throw new SkillOperationError("CONFLICT", "Skill file changed since it was read", {
      path: skillFile,
      detail: currentVersion,
    });
  }
  assertWritableSkillMarkdown(input.contents);

  try {
    await withSkillCommit(commitKey(realRoot, target), () =>
      runEffect(
        writeFileStringAtomically({
          filePath: skillFile,
          contents: bytes,
          beforeCommit: async () => {
            await assertSkillRootUnchanged(target, realRoot);
            await assertNoSymlinkedComponents(realRoot, directory);
            const latestStat = await lstatOrNull(skillFile);
            if (latestStat === null || latestStat.isSymbolicLink() || !latestStat.isFile()) {
              throw new SkillOperationError("CONFLICT", "Skill file changed while saving", {
                path: skillFile,
              });
            }
            const latestRealFile = await resolveRealPathWithinRoot(realRoot, skillFile);
            if (latestRealFile === null) {
              throw new SkillOperationError("FORBIDDEN", "Skill file left the skills root", {
                path: skillFile,
              });
            }
            const latestBytes = await readBoundedFile(
              latestRealFile,
              SKILL_FILE_MAX_BYTES,
              `Skill file ${skillFile}`,
            );
            if (
              input.expectedVersion !== undefined &&
              versionOfBytes(latestBytes) !== input.expectedVersion
            ) {
              throw new SkillOperationError("CONFLICT", "Skill file changed while saving", {
                path: skillFile,
              });
            }
          },
        }),
      ),
    );
  } catch (cause) {
    throw mapFsError(cause, `Write of ${skillFile}`);
  }

  await notifyChanged(input.onChanged);
  return { path: skillFile, directory, version: versionOfBytes(bytes) };
}

// A skill stops the scanner's descent. A namespace and its children must
// share a commit lock, otherwise two successful installs can hide one another.
function commitKey(realRoot: string, target: ResolvedSkillTarget) {
  return nodePath.join(realRoot, target.segments[0]!);
}

async function checkSkillLocation(realRoot: string, target: ResolvedSkillTarget) {
  let parent = realRoot;
  for (const name of target.segments) {
    if (skipSkillDirectory(name))
      throw new SkillOperationError("INVALID", "Reserved skill directory");
    const siblings: string[] = await fs.readdir(parent).catch((cause: unknown) => {
      if (hasErrno(cause, "ENOENT")) return [];
      throw mapFsError(cause, "Read of skill directory");
    });
    if (await lstatOrNull(nodePath.join(parent, SKILL_FILE_NAME)))
      throw new SkillOperationError(
        "CONFLICT",
        "A skill cannot be installed inside another skill.",
      );
    if (
      siblings.some((sibling) => sibling !== name && sibling.toLowerCase() === name.toLowerCase())
    )
      throw new SkillOperationError(
        "CONFLICT",
        "A skill folder with different capitalization already exists.",
      );
    parent = nodePath.join(parent, name);
  }
}

// ── Create ───────────────────────────────────────────────────────────

export async function createSkill(input: SkillCreateOperationInput): Promise<SkillCreateResult> {
  assertValidSkillName(input.target.relativePath);
  const target = resolveSkillTarget(input);
  const bytes = assertContentsSize(input.contents);
  const realRoot = await ensureRootDirectory(target);
  const directory = nodePath.join(realRoot, ...target.segments);
  const skillFile = nodePath.join(directory, SKILL_FILE_NAME);

  await withSkillCommit(commitKey(realRoot, target), async () => {
    await assertSkillRootUnchanged(target, realRoot);
    await assertNoSymlinkedComponents(realRoot, nodePath.dirname(directory), {
      allowMissing: true,
    });
    await checkSkillLocation(realRoot, target);
    const existing = await lstatOrNull(directory);
    if (existing !== null) {
      throw new SkillOperationError(
        "CONFLICT",
        `Skill folder already exists: ${target.relativePath}`,
        {
          path: directory,
        },
      );
    }
    assertWritableSkillMarkdown(input.contents);

    let preparedDirectory: string | null;
    try {
      preparedDirectory = await prepareRealPathForWriteWithinRoot(realRoot, directory);
    } catch (cause) {
      throw mapFsError(cause, `Create of ${directory}`);
    }
    if (preparedDirectory === null) {
      throw new SkillOperationError("FORBIDDEN", "Skill folder escapes the skills root", {
        path: directory,
      });
    }

    try {
      await fs.mkdir(directory, { mode: 0o700 });
    } catch (cause) {
      if (hasErrno(cause, "EEXIST")) {
        throw new SkillOperationError(
          "CONFLICT",
          `Skill folder already exists: ${target.relativePath}`,
          {
            path: directory,
          },
        );
      }
      throw mapFsError(cause, `Create of ${directory}`);
    }

    const createdDirectoryStat = await lstatOrNull(directory);
    if (
      createdDirectoryStat === null ||
      createdDirectoryStat.isSymbolicLink() ||
      !createdDirectoryStat.isDirectory()
    ) {
      throw new SkillOperationError("FORBIDDEN", "Skill folder is not a real directory", {
        path: directory,
      });
    }

    let created: boolean;
    try {
      created = await runEffect(
        createFileStringExclusively({ filePath: skillFile, contents: bytes }),
      );
    } catch (cause) {
      // Only remove the folder this call created; rmdir refuses a non-empty tree.
      await fs.rmdir(directory).catch(() => undefined);
      throw mapFsError(cause, `Create of ${skillFile}`);
    }
    if (!created) {
      await fs.rmdir(directory).catch(() => undefined);
      throw new SkillOperationError("CONFLICT", `${SKILL_FILE_NAME} already exists`, {
        path: skillFile,
      });
    }
  });
  await notifyChanged(input.onChanged);
  return { path: skillFile, directory, version: versionOfBytes(bytes) };
}

// ── Delete ───────────────────────────────────────────────────────────

export async function deleteSkill(input: SkillDeleteOperationInput): Promise<SkillDeleteResult> {
  const target = resolveSkillTarget(input);
  const realRoot = await requireRealRoot(target.root, target.cwd);
  if (target.segments.length === 0) {
    throw new SkillOperationError("FORBIDDEN", "Refusing to delete the skills root", {
      path: realRoot,
    });
  }
  const directory = nodePath.join(realRoot, ...target.segments);
  if (nodePath.resolve(directory) === nodePath.resolve(realRoot)) {
    throw new SkillOperationError("FORBIDDEN", "Refusing to delete the skills root", {
      path: directory,
    });
  }

  const trashed = await withSkillCommit(commitKey(realRoot, target), async () => {
    await assertSkillRootUnchanged(target, realRoot);
    const directoryStat = await lstatOrNull(directory);
    if (directoryStat === null) {
      throw new SkillOperationError("NOT_FOUND", `Skill folder not found: ${target.relativePath}`, {
        path: directory,
      });
    }
    const isSymlink = directoryStat.isSymbolicLink();
    if (!isSymlink && !directoryStat.isDirectory()) {
      throw new SkillOperationError("NOT_FOUND", `Not a skill folder: ${target.relativePath}`, {
        path: directory,
      });
    }

    // A symlinked parent would make the rename move an entry outside the root.
    await assertNoSymlinkedComponents(realRoot, nodePath.dirname(directory));

    if (!isSymlink && !(await lstatOrNull(nodePath.join(directory, SKILL_FILE_NAME)))) {
      throw new SkillOperationError("CONFLICT", "This folder no longer contains a skill.");
    }
    const versionLookup = await lookupSkillVersion(realRoot, directory);
    const currentVersion = versionLookup.kind === "found" ? versionLookup.version : undefined;
    if (input.expectedVersion !== undefined && input.expectedVersion !== currentVersion) {
      throw new SkillOperationError("CONFLICT", "Skill file changed since it was read", {
        path: directory,
        ...(currentVersion === undefined ? {} : { detail: currentVersion }),
      });
    }

    const deletedAt = new Date().toISOString();
    return moveEntryToTrash({
      baseDir: input.baseDir,
      scope: target.scope,
      cwd: target.cwd,
      entryPath: directory,
      relativePath: target.relativePath,
      ...(currentVersion === undefined ? {} : { version: currentVersion }),
      deletedAt,
    });
  });

  await notifyChanged(input.onChanged);
  return { trashedPath: trashed.entryDirectory };
}

// ── Copy and import ──────────────────────────────────────────────────

interface CopyCounters {
  files: number;
  bytes: number;
  readonly warnings: string[];
}

function warnOnce(counters: CopyCounters, message: string): void {
  if (counters.warnings.length < MAX_REPORTED_WARNINGS) {
    counters.warnings.push(message);
  }
}

async function copyFileNoFollow(input: {
  readonly sourcePath: string;
  readonly destinationPath: string;
  readonly expectedSize: number;
  readonly maxBytes: number;
}): Promise<void> {
  const handle = await fs.open(input.sourcePath, READ_FILE_FLAGS);
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) {
      throw new SkillOperationError("INVALID", "Source entry is not a regular file", {
        path: input.sourcePath,
      });
    }
    if (stat.size !== input.expectedSize) {
      throw new SkillOperationError("CONFLICT", "Source entry changed while copying", {
        path: input.sourcePath,
      });
    }
    if (stat.size > input.maxBytes) {
      throw new SkillOperationError("TOO_LARGE", "Copied skill exceeds the size limit", {
        path: input.sourcePath,
      });
    }
    const buffer = Buffer.alloc(stat.size);
    let offset = 0;
    while (offset < buffer.length) {
      const { bytesRead } = await handle.read(buffer, offset, buffer.length - offset, offset);
      if (bytesRead === 0) break;
      offset += bytesRead;
    }
    if (offset !== buffer.length) {
      throw new SkillOperationError("IO", "Source entry shrank while copying", {
        path: input.sourcePath,
      });
    }
    await fs.writeFile(input.destinationPath, buffer, { flag: "wx", mode: 0o600 });
  } catch (cause) {
    throw mapFsError(cause, `Copy of ${input.sourcePath}`);
  } finally {
    await handle.close().catch(() => undefined);
  }
}

async function copySkillTree(input: {
  readonly sourceDirectory: string;
  readonly destinationDirectory: string;
  readonly counters: CopyCounters;
  readonly depth: number;
}): Promise<void> {
  if (input.depth > SKILL_IMPORT_MAX_DEPTH) {
    throw new SkillOperationError(
      "TOO_LARGE",
      `Skill folders may be at most ${SKILL_IMPORT_MAX_DEPTH} levels deep`,
      { path: input.sourceDirectory },
    );
  }

  const entries = (await fs.readdir(input.sourceDirectory, { withFileTypes: true })).toSorted(
    (left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0),
  );

  for (const entry of entries) {
    const sourcePath = nodePath.join(input.sourceDirectory, entry.name);
    const destinationPath = nodePath.join(input.destinationDirectory, entry.name);
    const stat = await fs.lstat(sourcePath);

    if (stat.isSymbolicLink()) {
      throw new SkillOperationError("INVALID", `Refusing to copy symlink: ${entry.name}`, {
        path: sourcePath,
      });
    }

    if (stat.isDirectory()) {
      if (entry.name.startsWith(".") || SKIPPED_DIRECTORY_NAMES.has(entry.name)) {
        warnOnce(input.counters, `Skipped directory ${entry.name}`);
        continue;
      }
      if (input.depth + 1 > SKILL_IMPORT_MAX_DEPTH) {
        throw new SkillOperationError(
          "TOO_LARGE",
          `Skill folders may be at most ${SKILL_IMPORT_MAX_DEPTH} levels deep`,
          { path: sourcePath },
        );
      }
      await fs.mkdir(destinationPath, { mode: 0o700 });
      await copySkillTree({
        ...input,
        sourceDirectory: sourcePath,
        destinationDirectory: destinationPath,
        depth: input.depth + 1,
      });
      continue;
    }

    if (!stat.isFile()) {
      throw new SkillOperationError("INVALID", `Unsupported entry type: ${entry.name}`, {
        path: sourcePath,
      });
    }
    // Dot files are frequently credentials (.env) or tooling metadata; never
    // copy them into a shared skill library.
    if (entry.name.startsWith(".")) {
      warnOnce(input.counters, `Skipped dot file ${entry.name}`);
      continue;
    }
    if (SKIPPED_FILE_NAMES.has(entry.name)) {
      warnOnce(input.counters, `Skipped file ${entry.name}`);
      continue;
    }
    if (entry.name === SKILL_FILE_NAME && stat.size > SKILL_FILE_MAX_BYTES) {
      throw new SkillOperationError(
        "TOO_LARGE",
        `${SKILL_FILE_NAME} must be at most ${SKILL_FILE_MAX_BYTES} bytes`,
        { path: sourcePath },
      );
    }

    input.counters.files += 1;
    if (input.counters.files > SKILL_IMPORT_MAX_FILES) {
      throw new SkillOperationError(
        "TOO_LARGE",
        `Skill folders may contain at most ${SKILL_IMPORT_MAX_FILES} files`,
        { path: sourcePath },
      );
    }
    input.counters.bytes += stat.size;
    if (input.counters.bytes > SKILL_IMPORT_MAX_BYTES) {
      throw new SkillOperationError(
        "TOO_LARGE",
        `Skill folders may total at most ${SKILL_IMPORT_MAX_BYTES} bytes`,
        { path: sourcePath },
      );
    }

    await copyFileNoFollow({
      sourcePath,
      destinationPath,
      expectedSize: stat.size,
      maxBytes: SKILL_IMPORT_MAX_BYTES,
    });
  }
}

/** Resolves a user-chosen folder to a real directory that contains a plain SKILL.md. */
async function resolveSkillSourceDirectory(sourcePath: string): Promise<string> {
  const trimmed = sourcePath.trim();
  if (trimmed.length === 0 || !nodePath.isAbsolute(trimmed)) {
    throw new SkillOperationError("INVALID", "Skill source must be an absolute path", {
      path: sourcePath,
    });
  }
  if (trimmed.includes("\u0000")) {
    throw new SkillOperationError("INVALID", "Skill source must not contain NUL", {
      path: sourcePath,
    });
  }

  const stat = await statOrNull(trimmed);
  if (stat === null) {
    throw new SkillOperationError("NOT_FOUND", "Skill source does not exist", { path: trimmed });
  }
  if (!stat.isDirectory()) {
    throw new SkillOperationError("INVALID", "Skill source must be a folder", { path: trimmed });
  }

  let realSource: string;
  try {
    realSource = await fs.realpath(trimmed);
  } catch (cause) {
    throw mapFsError(cause, `Skill source ${trimmed}`, "NOT_FOUND");
  }

  const skillStat = await lstatOrNull(nodePath.join(realSource, SKILL_FILE_NAME));
  if (skillStat === null || !skillStat.isFile()) {
    throw new SkillOperationError("INVALID", `Skill source has no regular ${SKILL_FILE_NAME}`, {
      path: trimmed,
    });
  }
  return realSource;
}

interface InstalledSkillFolder {
  readonly path: string;
  readonly directory: string;
  readonly warnings: ReadonlyArray<string>;
}

async function installSkillFolder(input: {
  readonly baseDir: string;
  readonly target: ResolvedSkillTarget;
  readonly sourceDirectory: string;
  readonly overwrite: boolean;
}): Promise<InstalledSkillFolder> {
  const realRoot = await ensureRootDirectory(input.target);
  const name = input.target.segments.at(-1);
  if (name === undefined) {
    throw new SkillOperationError("INVALID", "Skill path is required", {
      path: input.target.relativePath,
    });
  }
  const parentDirectory = nodePath.join(realRoot, ...input.target.segments.slice(0, -1));
  const destinationDirectory = nodePath.join(parentDirectory, name);

  if (nodePath.resolve(destinationDirectory) === nodePath.resolve(input.sourceDirectory)) {
    throw new SkillOperationError("CONFLICT", "Source and destination are the same folder", {
      path: destinationDirectory,
    });
  }
  if (isContainedPath(destinationDirectory, input.sourceDirectory)) {
    throw new SkillOperationError("CONFLICT", "Destination folder contains the source folder", {
      path: destinationDirectory,
    });
  }
  if (isContainedPath(input.sourceDirectory, destinationDirectory)) {
    throw new SkillOperationError("CONFLICT", "Destination folder is inside the source folder", {
      path: destinationDirectory,
    });
  }

  await assertNoSymlinkedComponents(realRoot, parentDirectory, { allowMissing: true });
  await checkSkillLocation(realRoot, input.target);
  let preparedDestination: string | null;
  try {
    // Preparing the destination creates every parent and validates the leaf name.
    preparedDestination = await prepareRealPathForWriteWithinRoot(realRoot, destinationDirectory);
  } catch (cause) {
    throw mapFsError(cause, `Create of ${parentDirectory}`);
  }
  if (preparedDestination === null) {
    throw new SkillOperationError("FORBIDDEN", "Skill folder escapes the skills root", {
      path: destinationDirectory,
    });
  }
  await assertNoSymlinkedComponents(realRoot, parentDirectory);

  await checkSkillLocation(realRoot, input.target);
  const existing = await lstatOrNull(destinationDirectory);
  if (existing !== null && !input.overwrite) {
    throw new SkillOperationError(
      "CONFLICT",
      `Skill folder already exists: ${input.target.relativePath}`,
      { path: destinationDirectory },
    );
  }

  const original = existing?.isDirectory()
    ? await lookupSkillVersion(realRoot, destinationDirectory)
    : null;
  if (existing && (!existing.isDirectory() || original?.kind !== "found")) {
    throw new SkillOperationError("CONFLICT", "Only an existing skill folder can be replaced.");
  }

  const stageDirectory = nodePath.join(parentDirectory, `${SKILL_STAGE_PREFIX}${randomUUID()}`);
  await fs.mkdir(stageDirectory, { mode: 0o700 }).catch((cause: unknown) => {
    throw mapFsError(cause, `Staging directory ${stageDirectory}`);
  });

  const counters: CopyCounters = { files: 0, bytes: 0, warnings: [] };
  try {
    await copySkillTree({
      sourceDirectory: input.sourceDirectory,
      destinationDirectory: stageDirectory,
      counters,
      depth: 0,
    });

    const stageStat = await fs.lstat(stageDirectory);
    if (stageStat.isSymbolicLink() || !stageStat.isDirectory()) {
      throw new SkillOperationError("IO", "Staging directory was replaced", {
        path: stageDirectory,
      });
    }

    await readBoundedFile(
      nodePath.join(stageDirectory, SKILL_FILE_NAME),
      SKILL_FILE_MAX_BYTES,
      "Staged skill",
    );
    await withSkillCommit(commitKey(realRoot, input.target), async () => {
      await assertSkillRootUnchanged(input.target, realRoot);
      await assertNoSymlinkedComponents(realRoot, parentDirectory);
      await checkSkillLocation(realRoot, input.target);
      let trashed: { entryDirectory: string; movedPath: string } | null = null;
      const current = await lstatOrNull(destinationDirectory);
      if (current !== null) {
        if (
          !input.overwrite ||
          !existing ||
          !current.isDirectory() ||
          current.dev !== existing.dev ||
          current.ino !== existing.ino
        ) {
          throw new SkillOperationError("CONFLICT", "Destination folder appeared while copying", {
            path: destinationDirectory,
          });
        }
        const overwrittenVersion = await lookupSkillVersion(realRoot, destinationDirectory);
        if (
          original?.kind !== "found" ||
          overwrittenVersion.kind !== "found" ||
          original.version !== overwrittenVersion.version
        ) {
          throw new SkillOperationError("CONFLICT", "Skill changed during import.");
        }
        trashed = await moveEntryToTrash({
          baseDir: input.baseDir,
          scope: input.target.scope,
          cwd: input.target.cwd,
          entryPath: destinationDirectory,
          relativePath: input.target.relativePath,
          version: overwrittenVersion.version,
          deletedAt: new Date().toISOString(),
        });
      } else if (existing) {
        throw new SkillOperationError("CONFLICT", "Skill was removed during import.");
      }

      try {
        await fs.rename(stageDirectory, destinationDirectory);
      } catch (cause) {
        // The old copy is in trash. Put it back before reporting failure so an
        // overwrite that cannot complete never removes the only working copy.
        if (trashed !== null) {
          const restored = await fs.rename(trashed.movedPath, destinationDirectory).then(
            () => true,
            () => false,
          );
          // Keep the trash entry when the restore loses a race: deleting it here
          // would destroy the only remaining copy of the previous skill.
          if (!restored) {
            throw new SkillOperationError(
              "IO",
              `Overwrite failed and the previous skill remains in trash: ${trashed.entryDirectory}`,
              { cause, path: trashed.entryDirectory },
            );
          }
          await fs
            .unlink(nodePath.join(trashed.entryDirectory, TRASH_MANIFEST_FILE_NAME))
            .catch(() => undefined);
          await fs.rmdir(trashed.entryDirectory).catch(() => undefined);
        }
        if (hasErrno(cause, "EEXIST", "ENOTEMPTY", "EISDIR", "ENOTDIR")) {
          throw new SkillOperationError("CONFLICT", "Destination folder appeared while copying", {
            cause,
            path: destinationDirectory,
          });
        }
        throw mapFsError(cause, `Install of ${destinationDirectory}`);
      }
    });
  } catch (cause) {
    await fs.rm(stageDirectory, { recursive: true, force: true }).catch(() => undefined);
    throw mapFsError(cause, `Copy of ${input.sourceDirectory}`);
  }

  return {
    path: nodePath.join(destinationDirectory, SKILL_FILE_NAME),
    directory: destinationDirectory,
    warnings: counters.warnings,
  };
}

export async function importSkill(input: SkillImportOperationInput): Promise<SkillImportResult> {
  assertValidSkillName(input.target.relativePath);
  const sourceDirectory = await resolveSkillSourceDirectory(input.sourcePath);
  const target = resolveSkillTarget(input);
  const installed = await installSkillFolder({
    baseDir: input.baseDir,
    target,
    sourceDirectory,
    overwrite: input.overwrite === true,
  });
  await notifyChanged(input.onChanged);
  return {
    path: installed.path,
    directory: installed.directory,
    warnings: [...installed.warnings],
  };
}

// The trash is user-editable, including in checked-out projects. Never accept a
// filesystem path from a manifest without applying the normal skill target rules.
type TrashOwner = { baseDir: string; cwd: string | undefined };
const trashId =
  /^\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-\d{3}Z-[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/u;

async function readTrashItem(owner: TrashOwner, id: string) {
  if (!trashId.test(id)) throw new SkillOperationError("INVALID", "Invalid skill trash entry");
  const scope = owner.cwd ? "project" : "global";
  const root = skillTrashRoot({ ...owner, scope });
  const entry = nodePath.join(root, id);
  const manifest = nodePath.join(entry, TRASH_MANIFEST_FILE_NAME);
  const base = owner.cwd ?? owner.baseDir;
  await assertNoSymlinkedComponents(base, manifest);
  const data = JSON.parse(
    (await readBoundedFile(manifest, 8192, "Skill trash manifest")).toString("utf8"),
  );
  if (data?.scope !== scope) throw new SkillOperationError("INVALID", "Invalid trash scope");
  const item = Schema.decodeUnknownSync(SkillTrashItem)({ ...data, id });
  const { segments } = parseSkillRelativePath(item.relativePath);
  const name = segments.at(-1);
  if (!name || segments.some(skipSkillDirectory))
    throw new SkillOperationError("INVALID", "Invalid skill name");
  const source = nodePath.join(entry, name === TRASH_MANIFEST_FILE_NAME ? "skill" : name);
  const file = nodePath.join(source, SKILL_FILE_NAME);
  await assertNoSymlinkedComponents(base, file);
  if (!(await fs.lstat(file)).isFile())
    throw new SkillOperationError("INVALID", "Missing skill file");
  return { item, source, manifest, entry, file };
}

export async function listSkillTrash(owner: TrashOwner): Promise<SkillTrashResult> {
  const root = skillTrashRoot({ ...owner, scope: owner.cwd ? "project" : "global" });
  await assertNoSymlinkedComponents(owner.cwd ?? owner.baseDir, root, { allowMissing: true });
  if (!(await lstatOrNull(root))) return { items: [], unavailable: 0 };
  const ids = (await fs.readdir(root))
    .filter((id) => trashId.test(id))
    .toSorted((left, right) => right.localeCompare(left));
  const items: SkillTrashItem[] = [];
  let unavailable = 0;
  for (const id of ids) {
    try {
      items.push((await readTrashItem(owner, id)).item);
    } catch {
      unavailable++;
    }
  }
  return { items, unavailable };
}

// A rename preserves supporting files (including dotfiles) exactly. Refuse
// links and special files that would gain a different meaning at the new path.
async function checkRestoreTree(
  directory: string,
  budget = { remaining: SKILL_IMPORT_MAX_FILES },
  depth = 0,
): Promise<void> {
  if (depth > SKILL_IMPORT_MAX_DEPTH)
    throw new SkillOperationError("TOO_LARGE", "Skill tree too deep to restore automatically.");
  const entries = await fs.opendir(directory);
  for await (const child of entries) {
    if (--budget.remaining < 0)
      throw new SkillOperationError("TOO_LARGE", "Too many files to restore automatically.");
    if (child.isDirectory())
      await checkRestoreTree(nodePath.join(directory, child.name), budget, depth + 1);
    else if (!child.isFile())
      throw new SkillOperationError("FORBIDDEN", "Cannot restore links or special files.");
  }
}

export async function restoreSkill(
  input: SkillMutationInput & { item: SkillTrashItem },
): Promise<SkillCreateResult> {
  const target = resolveSkillTarget(input);
  const owner = { baseDir: input.baseDir, cwd: target.cwd };
  if (target.relativePath !== input.item.relativePath)
    throw new SkillOperationError("INVALID", "Trash destination mismatch");
  const realRoot = await ensureRootDirectory(target);
  const directory = nodePath.join(realRoot, ...target.segments);
  const parent = nodePath.dirname(directory);
  const path = nodePath.join(directory, SKILL_FILE_NAME);
  await withSkillCommit(commitKey(realRoot, target), async () => {
    const { item, source, manifest, entry, file } = await readTrashItem(owner, input.item.id);
    if (
      item.relativePath !== target.relativePath ||
      item.version !== input.item.version ||
      item.deletedAt !== input.item.deletedAt
    )
      throw new SkillOperationError("CONFLICT", "Trash entry changed. Refresh and try again.");
    await checkRestoreTree(source);
    const bytes = await readBoundedFile(file, SKILL_FILE_MAX_BYTES, "Trashed skill");
    if (versionOfBytes(bytes) !== item.version)
      throw new SkillOperationError("CONFLICT", "Trashed skill changed on disk.");
    await assertSkillRootUnchanged(target, realRoot);
    await assertNoSymlinkedComponents(realRoot, parent, { allowMissing: true });
    await checkSkillLocation(realRoot, target);
    if (!(await prepareRealPathForWriteWithinRoot(realRoot, directory)))
      throw new SkillOperationError("FORBIDDEN", "Restore path escapes the skills root");
    await assertNoSymlinkedComponents(realRoot, parent);
    if (await lstatOrNull(directory))
      throw new SkillOperationError(
        "CONFLICT",
        "A folder already exists at the original location.",
      );
    await assertNoSymlinkedComponents(owner.cwd ?? owner.baseDir, file);
    await fs.rename(source, directory);
    // Only remove the now-empty record, never recursively remove other files.
    await fs
      .unlink(manifest)
      .then(() => fs.rmdir(entry))
      .catch(() => undefined);
  });
  await notifyChanged(input.onChanged);
  return { path, directory, version: input.item.version };
}
