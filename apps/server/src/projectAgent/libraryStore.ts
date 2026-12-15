import * as fs from "node:fs/promises";
import * as path from "node:path";

import type { LibraryEntry, ProjectId } from "@synara/contracts";
import { normalizeProjectDocumentPath } from "@synara/shared/projectAgent";
import { Effect } from "effect";

import type { GitCoreShape } from "../git/Services/GitCore.ts";
import type { GitCommandError } from "../git/Errors.ts";
import {
  isContainedPath,
  prepareRealPathForWriteWithinRoot,
  resolveRealPathForCreateWithinRoot,
  resolveRealPathWithinRoot,
} from "../workspace/realPathContainment.ts";
import { LibraryError } from "./Errors.ts";
import { commitLibraryChange, initLibraryRepo } from "./libraryGit.ts";
import { projectContextRoot } from "./materializer.ts";

const fail = (message: string, code: "not-found" | "forbidden" | "invalid" | "conflict") =>
  new LibraryError({ message, code });

// A stray ".git" segment would hand callers raw control over history plumbing.
const GIT_DIR_SEGMENT = ".git";
const LIBRARY_MARKER_NAME = ".synara-library";
const LIBRARY_MARKER_HEADING = "synara-library";

interface LibraryMarker {
  readonly owner: string | null;
}

const readLibraryMarker = (root: string) =>
  Effect.promise(async (): Promise<LibraryMarker | null> => {
    try {
      const text = await fs.readFile(path.join(root, LIBRARY_MARKER_NAME), "utf8");
      const lines = text.split("\n");
      if (lines[0] !== LIBRARY_MARKER_HEADING) return null;
      return { owner: lines[1]?.trim() || null };
    } catch {
      return null;
    }
  });

const writeLibraryMarker = (root: string, projectId: ProjectId) =>
  Effect.tryPromise({
    try: () =>
      fs.writeFile(
        path.join(root, LIBRARY_MARKER_NAME),
        `${LIBRARY_MARKER_HEADING}\n${projectId}\n`,
        "utf8",
      ),
    catch: toPathError("Could not write the library marker."),
  });
// .git is skipped case-insensitively so case-insensitive filesystems cannot surface a differently-cased repo dir.
const IGNORED_ENTRY_NAMES = new Set([
  ".DS_Store",
  "Thumbs.db",
  ".gitkeep",
  ".gitignore",
  ".gitattributes",
  LIBRARY_MARKER_NAME,
]);

export const isGitDirName = (name: string) => name.toLowerCase() === GIT_DIR_SEGMENT;

// Reserved everywhere: an upload or rename onto .gitignore would rewrite repo policy, and .GITIGNORE hits it on case-insensitive filesystems.
const isReservedEntryName = (name: string) =>
  [...IGNORED_ENTRY_NAMES].some((reserved) => reserved.toLowerCase() === name.toLowerCase());

const hasGitMetadataSegment = (target: string) =>
  target.split(/[\\/]/).some((segment) => isGitDirName(segment));

// On case-insensitive filesystems `.GIT/config` resolves inside the root while addressing .git, so check the resolved path.
const rejectGitMetadata = (root: string, resolved: string, displayPath: string) =>
  Effect.gen(function* () {
    const realRoot = yield* Effect.tryPromise({
      try: () => fs.realpath(root),
      catch: toPathError(`Could not resolve the library root.`),
    });
    const relative = path.relative(realRoot, resolved);
    if (hasGitMetadataSegment(relative)) {
      return yield* fail(
        `Library path "${displayPath}" addresses repository metadata.`,
        "forbidden",
      );
    }
    return resolved;
  });

export function resolveLibraryRoot(input: {
  readonly stateDir: string;
  readonly projectId: ProjectId;
  readonly libraryPath?: string | undefined;
}): Effect.Effect<string, LibraryError> {
  return Effect.suspend(() => {
    if (input.libraryPath === undefined) {
      return Effect.succeed(
        path.join(projectContextRoot(input.stateDir, input.projectId), "library"),
      );
    }
    if (!path.isAbsolute(input.libraryPath) || input.libraryPath.split(/[\\/]/).includes("..")) {
      return Effect.fail(
        fail("libraryPath must be an absolute path without '..' segments.", "invalid"),
      );
    }
    return Effect.succeed(path.normalize(input.libraryPath));
  });
}

export function normalizeLibraryRelativePath(rawPath: string) {
  return Effect.try({
    try: () => normalizeProjectDocumentPath(rawPath),
    catch: () => fail(`Library path "${rawPath}" is not a valid relative path.`, "invalid"),
  }).pipe(
    Effect.flatMap((normalized) =>
      normalized.split("/").some(isGitDirName)
        ? Effect.fail(fail("Library paths cannot address repository metadata.", "forbidden"))
        : normalized.split("/").some(isReservedEntryName)
          ? Effect.fail(fail(`Library path "${rawPath}" is reserved for Synara.`, "forbidden"))
          : Effect.succeed(normalized),
    ),
  );
}

const toPathError = (message: string) => (cause: unknown) =>
  new LibraryError({ message, code: "invalid", cause });

export function resolveLibraryDir(
  root: string,
  relativePath?: string | undefined,
): Effect.Effect<string, LibraryError> {
  return Effect.gen(function* () {
    const normalized =
      relativePath === undefined || relativePath === ""
        ? ""
        : yield* normalizeLibraryRelativePath(relativePath);
    const candidate = path.resolve(root, ...normalized.split("/").filter(Boolean));
    const resolved = yield* Effect.tryPromise({
      try: () => resolveRealPathWithinRoot(root, candidate),
      catch: toPathError(`Could not resolve "${normalized || "."}" inside the library.`),
    });
    if (resolved === null) {
      return yield* fail(
        `Library path "${normalized || "."}" escapes the library root.`,
        "forbidden",
      );
    }
    yield* rejectGitMetadata(root, resolved, normalized || ".");
    const stat = yield* Effect.tryPromise({
      try: () => fs.stat(resolved),
      catch: () => fail(`Library path "${normalized || "."}" was not found.`, "not-found"),
    });
    if (!stat.isDirectory()) {
      return yield* fail(`Library path "${normalized}" is not a directory.`, "invalid");
    }
    return resolved;
  });
}

export function resolveLibraryTarget(
  root: string,
  relativePath: string,
): Effect.Effect<string, LibraryError> {
  return Effect.gen(function* () {
    const normalized = yield* normalizeLibraryRelativePath(relativePath);
    const candidate = path.resolve(root, ...normalized.split("/"));
    const resolved = yield* Effect.tryPromise({
      try: () => resolveRealPathWithinRoot(root, candidate),
      catch: toPathError(`Could not resolve "${normalized}" inside the library.`),
    });
    if (resolved === null) {
      return yield* fail(`Library path "${normalized}" escapes the library root.`, "forbidden");
    }
    return yield* rejectGitMetadata(root, resolved, normalized);
  });
}

export function resolveLibraryCreateTarget(
  root: string,
  relativePath: string,
): Effect.Effect<string, LibraryError> {
  return Effect.gen(function* () {
    const normalized = yield* normalizeLibraryRelativePath(relativePath);
    const candidate = path.resolve(root, ...normalized.split("/"));
    const resolved = yield* Effect.tryPromise({
      try: () => resolveRealPathForCreateWithinRoot(root, candidate),
      catch: toPathError(`Could not resolve "${normalized}" inside the library.`),
    });
    if (resolved === null) {
      return yield* fail(`Library path "${normalized}" escapes the library root.`, "forbidden");
    }
    return yield* rejectGitMetadata(root, resolved, normalized);
  });
}

export function resolveLibraryWriteTarget(
  root: string,
  relativePath: string,
): Effect.Effect<string, LibraryError> {
  return Effect.gen(function* () {
    const normalized = yield* normalizeLibraryRelativePath(relativePath);
    const candidate = path.resolve(root, ...normalized.split("/"));
    const resolved = yield* Effect.tryPromise({
      try: () => prepareRealPathForWriteWithinRoot(root, candidate),
      catch: toPathError(`Could not resolve "${normalized}" inside the library.`),
    });
    if (resolved === null) {
      return yield* fail(`Library path "${normalized}" escapes the library root.`, "forbidden");
    }
    return yield* rejectGitMetadata(root, resolved, normalized);
  });
}

// Git tracks no empty directories, so a fresh folder gets a .gitkeep that persists in the commit and stays hidden.
export function createLibraryDirectory(
  root: string,
  relativePath: string,
): Effect.Effect<{ readonly dir: string }, LibraryError> {
  return Effect.gen(function* () {
    const target = yield* resolveLibraryCreateTarget(root, relativePath);
    yield* Effect.tryPromise({
      try: async () => {
        await fs.mkdir(target, { recursive: true });
        if ((await fs.readdir(target)).length === 0) {
          await fs.writeFile(path.join(target, ".gitkeep"), "", "utf8");
        }
      },
      catch: toPathError(`Could not create library directory "${relativePath}".`),
    });
    return { dir: target };
  });
}

// Inspect the leaf with lstat so a symlink is unlinked rather than followed into its target.
export function deleteLibraryEntry(
  root: string,
  relativePath: string,
): Effect.Effect<void, LibraryError> {
  return Effect.gen(function* () {
    const normalized = yield* normalizeLibraryRelativePath(relativePath);
    const parentRelative = path.posix.dirname(normalized);
    const leaf = path.posix.basename(normalized);
    const parentDir = yield* resolveLibraryDir(
      root,
      parentRelative === "." ? undefined : parentRelative,
    );
    const target = path.join(parentDir, leaf);
    const stat = yield* Effect.tryPromise({
      try: () => fs.lstat(target),
      catch: () => fail(`Library path "${normalized}" was not found.`, "not-found"),
    });
    yield* Effect.tryPromise({
      try: () =>
        stat.isDirectory() && !stat.isSymbolicLink()
          ? fs.rm(target, { recursive: true })
          : fs.rm(target),
      catch: toPathError(`Could not delete library entry "${normalized}".`),
    });
  });
}

// POSIX rename would silently clobber an existing file, losing an uncommitted entry.
export function renameLibraryEntry(
  root: string,
  from: string,
  to: string,
): Effect.Effect<void, LibraryError> {
  return Effect.gen(function* () {
    const source = yield* resolveLibraryTarget(root, from);
    const destination = yield* resolveLibraryCreateTarget(root, to);
    const existing = yield* Effect.tryPromise({
      try: () => fs.stat(destination),
      catch: () => fail("missing", "invalid"),
    }).pipe(Effect.catch(() => Effect.succeed(null)));
    if (existing !== null) {
      return yield* fail(`A library entry already exists at "${to}".`, "conflict");
    }
    yield* Effect.tryPromise({
      try: () => fs.rename(source, destination),
      catch: toPathError(`Could not rename "${from}" to "${to}".`),
    });
  });
}

export function listLibraryEntries(
  root: string,
  relativePath?: string | undefined,
  budget?: { remaining: number; truncated: boolean },
): Effect.Effect<LibraryEntry[], LibraryError> {
  return Effect.gen(function* () {
    const normalizedParent =
      relativePath === undefined || relativePath === ""
        ? ""
        : yield* normalizeLibraryRelativePath(relativePath);
    const dir = yield* resolveLibraryDir(root, normalizedParent);
    const dirents = yield* Effect.tryPromise({
      try: async () => {
        if (!budget) return fs.readdir(dir, { withFileTypes: true });
        const entries = [];
        for await (const entry of await fs.opendir(dir)) {
          if (budget.remaining === 0) {
            budget.truncated = true;
            break;
          }
          budget.remaining--;
          entries.push(entry);
        }
        return entries;
      },
      catch: toPathError("Failed to list the library directory."),
    });
    const entries: LibraryEntry[] = [];
    for (const dirent of dirents) {
      if (
        IGNORED_ENTRY_NAMES.has(dirent.name) ||
        isGitDirName(dirent.name) ||
        isReservedEntryName(dirent.name)
      )
        continue;
      const absolutePath = path.join(dir, dirent.name);
      const stat = yield* Effect.tryPromise({
        try: () => fs.lstat(absolutePath),
        catch: toPathError(`Failed to inspect library entry "${dirent.name}".`),
      });
      if (stat.isSymbolicLink()) {
        // Never follow links into the listing; surfacing them as files would let a later preview read escape the root.
        continue;
      }
      const kind = stat.isDirectory() ? "directory" : stat.isFile() ? "file" : null;
      if (kind === null) continue;
      entries.push({
        name: dirent.name,
        // Report against the caller's parent path: the resolved dir may differ when the state dir is a symlink (/var vs /private/var).
        relativePath: normalizedParent ? `${normalizedParent}/${dirent.name}` : dirent.name,
        kind,
        sizeBytes: kind === "file" ? stat.size : 0,
        modifiedAt: stat.mtime.toISOString(),
      });
    }
    entries.sort((a, b) =>
      a.kind !== b.kind ? (a.kind === "directory" ? -1 : 1) : a.name.localeCompare(b.name),
    );
    return entries;
  });
}

export function searchLibraryEntries(
  root: string,
  input: { query: string; cursor?: number | undefined; relativePath?: string | undefined },
  limit = 50,
  maxEntries = 5000,
) {
  return Effect.gen(function* () {
    const matches: LibraryEntry[] = [];
    const needle = input.query.trim().toLowerCase();
    const budget = { remaining: maxEntries, truncated: false };
    const pending = [{ dir: input.relativePath ?? "", depth: 0 }];
    const offset = input.cursor ?? 0;
    let skipped = 0;
    while (pending.length) {
      const current = pending.pop()!;
      const listing = listLibraryEntries(root, current.dir, budget);
      const entries = yield* current.depth === 0
        ? listing
        : listing.pipe(
            Effect.catch(() => {
              budget.truncated = true;
              return Effect.succeed([] as LibraryEntry[]);
            }),
          );
      for (const entry of entries) {
        if (entry.kind === "directory") {
          if (current.depth < 24)
            pending.push({ dir: entry.relativePath, depth: current.depth + 1 });
          else budget.truncated = true;
        }
        if (!entry.relativePath.toLowerCase().includes(needle)) continue;
        if (skipped < offset) {
          skipped++;
          continue;
        }
        if (matches.length === limit)
          return { entries: matches, nextCursor: offset + limit, truncated: budget.truncated };
        matches.push(entry);
      }
      if (budget.remaining === 0 && pending.length) {
        budget.truncated = true;
        break;
      }
    }
    return { entries: matches, nextCursor: null, truncated: budget.truncated };
  });
}

const LIBRARY_GITIGNORE = ".DS_Store\nThumbs.db\n";
const LIBRARY_GITATTRIBUTES =
  [
    "*.png binary",
    "*.jpg binary",
    "*.jpeg binary",
    "*.gif binary",
    "*.webp binary",
    "*.bmp binary",
    "*.ico binary",
    "*.pdf binary",
    "*.zip binary",
    "*.tar binary",
    "*.gz binary",
    "*.7z binary",
    "*.mp4 binary",
    "*.mp3 binary",
    "*.wav binary",
  ].join("\n") + "\n";

const pathExists = (target: string) =>
  Effect.tryPromise({
    try: async () => {
      await fs.access(target);
      return true;
    },
    catch: () => fail("access failed", "invalid"),
  }).pipe(Effect.catch(() => Effect.succeed(false)));

export function ensureLibraryRepo(
  git: GitCoreShape,
  root: string,
  projectId: ProjectId,
  options?: { readonly isManaged?: boolean | undefined },
): Effect.Effect<void, LibraryError | GitCommandError> {
  return Effect.gen(function* () {
    yield* Effect.tryPromise({
      try: () => fs.mkdir(root, { recursive: true }),
      catch: (cause) => new LibraryError({ message: "Failed to create the library root.", cause }),
    });
    if (yield* pathExists(path.join(root, GIT_DIR_SEGMENT))) {
      const marker = yield* readLibraryMarker(root);
      if (marker === null) {
        if (options?.isManaged !== true) {
          return yield* fail(
            `Library root "${root}" is a git repository that was not created by Synara.`,
            "forbidden",
          );
        }
        yield* writeLibraryMarker(root, projectId);
        return;
      }
      if (marker.owner !== null && marker.owner !== projectId) {
        return yield* fail(`Library root "${root}" already belongs to another hub.`, "forbidden");
      }
      if (marker.owner === null) yield* writeLibraryMarker(root, projectId);
      return;
    }
    yield* initLibraryRepo(git, root);
    yield* Effect.tryPromise({
      try: async () => {
        await fs.writeFile(path.join(root, ".gitignore"), LIBRARY_GITIGNORE, "utf8");
        await fs.writeFile(path.join(root, ".gitattributes"), LIBRARY_GITATTRIBUTES, "utf8");
        await fs.mkdir(path.join(root, "Artifacts"), { recursive: true });
        // Git tracks no empty directories; a keep file makes Artifacts appear in the initial commit and in fresh clones.
        await fs.writeFile(path.join(root, "Artifacts", ".gitkeep"), "", "utf8");
      },
      catch: (cause) =>
        new LibraryError({ message: "Failed to seed the library repository.", cause }),
    });
    yield* writeLibraryMarker(root, projectId);
    yield* commitLibraryChange(git, root, "Initialize library");
  });
}

// The old location is never deleted, so a failed or partial move leaves a usable copy behind.
export function moveLibraryRoot(input: {
  readonly fromRoot: string;
  readonly toRoot: string;
  readonly projectId: ProjectId;
}): Effect.Effect<{ readonly moved: boolean }, LibraryError> {
  return Effect.gen(function* () {
    const fromRoot = path.resolve(input.fromRoot);
    const toRoot = path.resolve(input.toRoot);
    if (fromRoot === toRoot) return { moved: false };
    const [fromReal, toReal] = yield* Effect.all([canonicalize(fromRoot), canonicalize(toRoot)]);
    if (fromReal === toReal) return { moved: false };
    if (isContainedPath(fromRoot, toRoot)) {
      return yield* fail(
        `Library destination "${toRoot}" is nested inside the current library.`,
        "invalid",
      );
    }
    // Validate the destination even when the source was never created, so configure cannot point at an occupied or foreign directory.
    const destinationExists = yield* pathExists(toRoot);
    if (destinationExists) {
      const destinationHasRepo = yield* pathExists(path.join(toRoot, GIT_DIR_SEGMENT));
      if (destinationHasRepo) {
        const marker = yield* readLibraryMarker(toRoot);
        if (marker !== null) {
          if (marker.owner !== null && marker.owner !== input.projectId) {
            return yield* fail(
              `Library destination "${toRoot}" already belongs to another hub.`,
              "conflict",
            );
          }
          return { moved: true };
        }
        return yield* fail(
          `Library destination "${toRoot}" is a git repository that was not created by Synara.`,
          "conflict",
        );
      }
      const remaining = yield* Effect.tryPromise({
        try: () => fs.readdir(toRoot),
        catch: (cause) =>
          new LibraryError({ message: "Failed to inspect the destination library.", cause }),
      });
      if (remaining.length > 0) {
        return yield* fail(
          `Library destination "${toRoot}" already exists and is not empty.`,
          "conflict",
        );
      }
    }
    if (!(yield* pathExists(fromRoot))) return { moved: false };
    yield* Effect.tryPromise({
      try: () => fs.cp(fromRoot, toRoot, { recursive: true, verbatimSymlinks: true }),
      catch: (cause) =>
        new LibraryError({
          message: `Failed to copy the library to "${toRoot}".`,
          code: "invalid",
          cause,
        }),
    });
    const sourceHadRepo = yield* pathExists(path.join(fromRoot, GIT_DIR_SEGMENT));
    const destinationHasRepo = yield* pathExists(path.join(toRoot, GIT_DIR_SEGMENT));
    if (sourceHadRepo && !destinationHasRepo) {
      return yield* fail(
        `Library copy at "${toRoot}" is missing its git metadata; the move was not applied.`,
        "invalid",
      );
    }
    return { moved: true };
  });
}

const canonicalize = (target: string) =>
  Effect.tryPromise({
    try: () => fs.realpath(target),
    catch: () => fail("unresolvable", "invalid"),
  }).pipe(Effect.catch(() => Effect.succeed(path.resolve(target))));

export function assertLibraryRootLocation(input: {
  readonly root: string;
  readonly stateDir: string;
  readonly groupsWorkspaceRoot: string;
  readonly studioWorkspaceRoot: string;
  readonly isCustomPath: boolean;
  readonly projectId: ProjectId;
}): Effect.Effect<void, LibraryError> {
  return Effect.gen(function* () {
    const realRoot = yield* canonicalize(input.root);
    const realStateDir = yield* canonicalize(input.stateDir);
    if (realRoot === realStateDir || isContainedPath(realRoot, realStateDir)) {
      return yield* fail(
        `Library path "${input.root}" cannot be the state directory or one of its ancestors.`,
        "forbidden",
      );
    }
    if (input.isCustomPath) {
      for (const allowed of [input.groupsWorkspaceRoot, input.studioWorkspaceRoot]) {
        const realAllowed = yield* canonicalize(allowed);
        if (realRoot === realAllowed || path.dirname(realRoot) === realAllowed) {
          return yield* fail(
            `Library path "${input.root}" cannot be a workspace folder.`,
            "forbidden",
          );
        }
      }
      const realContextHome = yield* canonicalize(path.join(input.stateDir, "project-context"));
      const relative = path.relative(realContextHome, realRoot);
      const firstSegment = relative.split(path.sep).find((segment) => segment.length > 0);
      if (
        relative === "" ||
        (!relative.startsWith("..") &&
          firstSegment !== undefined &&
          firstSegment !== input.projectId)
      ) {
        return yield* fail(
          `Library path "${input.root}" is inside another hub's managed area.`,
          "forbidden",
        );
      }
    }
    const stat = yield* Effect.tryPromise({
      try: () => fs.stat(realRoot),
      catch: () => fail("missing", "invalid"),
    }).pipe(Effect.catch(() => Effect.succeed(null)));
    if (stat === null) return;
    if (!stat.isDirectory()) {
      return yield* fail(`Library path "${input.root}" is not a directory.`, "invalid");
    }
    const marker = yield* readLibraryMarker(realRoot);
    if (marker !== null) {
      if (marker.owner !== null && marker.owner !== input.projectId) {
        return yield* fail(
          `Library path "${input.root}" already belongs to another hub.`,
          "forbidden",
        );
      }
      return;
    }
    if (yield* pathExists(path.join(realRoot, GIT_DIR_SEGMENT))) {
      if (!input.isCustomPath) return;
      return yield* fail(
        `Library path "${input.root}" is a git repository that was not created by Synara.`,
        "forbidden",
      );
    }
    const remaining = yield* Effect.tryPromise({
      try: () => fs.readdir(realRoot),
      catch: (cause) => new LibraryError({ message: "Failed to inspect the library path.", cause }),
    });
    if (remaining.length > 0) {
      return yield* fail(
        `Library path "${input.root}" is not empty; pick an empty folder or a Synara-managed location.`,
        "forbidden",
      );
    }
  });
}
