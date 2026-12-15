// Merge native provider metadata by local workspace identity, retaining each thread's source cwd.
import path from "node:path";
import { setImmediate } from "node:timers/promises";

import type { ProjectId, ProjectImportProvider, ProviderInstanceId } from "@synara/contracts";
import { isWorkspaceRootWithin } from "@synara/shared/threadWorkspace";

import type {
  NativeImportSession,
  NativeProjectImportCatalog,
} from "../provider/projectImportTypes";
import {
  canonicalImportPath,
  findImportGitWorkspace,
  importDirectoryExists,
  importPathIdentity,
  projectImportKey,
} from "./projectImportPaths";

export interface ResolvedImportSession extends NativeImportSession {
  key: string;
  provider: ProjectImportProvider;
  /** The account the session was discovered through; undefined means the default. */
  providerInstanceId?: ProviderInstanceId;
  sourceHome: string;
  /** Physical path at discovery. Native SDK lookups still use the original cwd. */
  physicalCwd: string;
}

export interface ResolvedImportProject {
  key: string;
  title: string;
  workspaceRoot: string;
  directoryExists: boolean;
  existingProjectId: ProjectId | null;
  providers: ProjectImportProvider[];
  /** Newest first. */
  threads: ResolvedImportSession[];
  /** Newest thread update; null without threads. */
  lastActiveAt: string | null;
  /** Distinct Git worktrees, other than the main checkout, the threads ran in. */
  worktreeCount: number;
  /** Missing folder only: the single same-named directory next to a known project folder. */
  suggestedWorkspaceRoot: string | null;
}

interface ExistingProject {
  readonly id: ProjectId;
  readonly title: string;
  readonly workspaceRoot: string;
  readonly kind?: string | undefined;
  readonly deletedAt: string | null;
}

function isAbsoluteDirectory(value: string): boolean {
  return value.trim().length > 0 && !value.includes("\0") && path.isAbsolute(value);
}

function contains(root: string, cwd: string): boolean {
  return isWorkspaceRootWithin(cwd, root, { platform: process.platform });
}

function mostSpecificRoot(roots: ReadonlyArray<string>, cwd: string): string | undefined {
  return roots
    .filter((root) => contains(root, cwd))
    .toSorted(
      (left, right) => importPathIdentity(right).length - importPathIdentity(left).length,
    )[0];
}

function cachedLookup<T>(lookup: (value: string) => Promise<T>): (value: string) => Promise<T> {
  const cache = new Map<string, Promise<T>>();
  return (value) => {
    let result = cache.get(value);
    if (!result) {
      result = lookup(value);
      cache.set(value, result);
    }
    return result;
  };
}

// A stale or inaccessible native cwd must not hide other providers' projects.
// Keep unexpected filesystem failures visible instead of treating them as missing paths.
export async function availableImportEntry<T>(lookup: () => Promise<T>): Promise<T | undefined> {
  try {
    return await lookup();
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (
      code === "EACCES" ||
      code === "EPERM" ||
      code === "EISDIR" ||
      code === "ENOTDIR" ||
      code === "ELOOP" ||
      code === "ENAMETOOLONG"
    )
      return undefined;
    throw error;
  }
}

export async function buildProjectImportCatalog(
  sources: ReadonlyArray<{
    provider: ProjectImportProvider;
    catalog: NativeProjectImportCatalog;
    providerInstanceId?: ProviderInstanceId;
  }>,
  existingProjects: ReadonlyArray<ExistingProject>,
): Promise<ResolvedImportProject[]> {
  const canonical = cachedLookup(canonicalImportPath);
  const gitWorkspace = cachedLookup(findImportGitWorkspace);
  const directoryExists = cachedLookup(importDirectoryExists);
  const existingByRoot = new Map<string, ExistingProject>();
  for (const project of existingProjects) {
    if (
      project.deletedAt !== null ||
      (project.kind && project.kind !== "project") ||
      !isAbsoluteDirectory(project.workspaceRoot)
    )
      continue;
    const root = await availableImportEntry(() => canonical(project.workspaceRoot));
    if (!root) continue;
    // Keep a deterministic existing destination even if an older database contains duplicate roots.
    const identity = importPathIdentity(root);
    if (!existingByRoot.has(identity))
      existingByRoot.set(identity, { ...project, workspaceRoot: root });
  }
  const declaredRoots = new Map<string, { root: string; title: string }>();
  for (const { provider, catalog } of sources) {
    if (provider !== "codex" || !isAbsoluteDirectory(catalog.sourceHome)) continue;
    for (const project of catalog.projects) {
      for (const value of project.roots) {
        if (!isAbsoluteDirectory(value)) continue;
        const root = await availableImportEntry(() => canonical(value));
        if (!root) continue;
        const identity = importPathIdentity(root);
        if (!declaredRoots.has(identity))
          declaredRoots.set(identity, { root, title: project.title });
      }
    }
  }
  const inferenceRoots = [
    ...[...existingByRoot.values()].map((project) => project.workspaceRoot),
    ...[...declaredRoots.values()].map((project) => project.root),
  ];
  const projects = new Map<string, ResolvedImportProject>();
  const importedSessionKeys = new Set<string>();

  const derivedWorkspace = cachedLookup(async (cwd: string): Promise<string> => {
    const git = await gitWorkspace(cwd);
    const existing = mostSpecificRoot(inferenceRoots, cwd);
    if (!git) return existing ?? cwd;
    // Saved Synara and explicitly declared Codex subprojects both outrank Git's root.
    if (existing && contains(git.worktree ?? git.root, existing)) return existing;
    if (git.worktree) {
      const originalCwd = path.join(git.root, path.relative(git.worktree, cwd));
      const originalExisting = mostSpecificRoot(inferenceRoots, originalCwd);
      if (originalExisting && contains(git.root, originalExisting)) return originalExisting;
    }
    return canonical(git.root);
  });

  const ensureProject = async (root: string, title: string, provider: ProjectImportProvider) => {
    const identity = importPathIdentity(root);
    let project = projects.get(identity);
    if (!project) {
      const existing = existingByRoot.get(identity);
      project = {
        key: projectImportKey("project", identity),
        title: existing?.title ?? declaredRoots.get(identity)?.title ?? title,
        workspaceRoot: root,
        directoryExists: await directoryExists(root),
        existingProjectId: existing?.id ?? null,
        providers: [],
        threads: [],
        lastActiveAt: null,
        worktreeCount: 0,
        suggestedWorkspaceRoot: null,
      };
      projects.set(identity, project);
    }
    if (!project.providers.includes(provider)) project.providers.push(provider);
    return project;
  };

  let sessionCount = 0;
  for (const { provider, catalog, providerInstanceId } of sources) {
    if (!isAbsoluteDirectory(catalog.sourceHome)) continue;
    const store = await canonical(catalog.sourceHome);
    const sourceProjects = new Map<
      string,
      { title: string; roots: string[]; hasUnavailableRoot: boolean }
    >();
    for (const sourceProject of catalog.projects) {
      const roots = new Map<string, string>();
      let hasUnavailableRoot = false;
      for (const sourceRoot of sourceProject.roots) {
        if (!isAbsoluteDirectory(sourceRoot)) continue;
        const physicalRoot = await availableImportEntry(() => canonical(sourceRoot));
        if (!physicalRoot) {
          hasUnavailableRoot = true;
          continue;
        }
        // Claude and Devin group by cwd. Use the same root for the group and its chats.
        const root =
          provider !== "codex"
            ? await availableImportEntry(() => derivedWorkspace(physicalRoot))
            : physicalRoot;
        if (!root) {
          hasUnavailableRoot = true;
          continue;
        }
        const project = await availableImportEntry(() =>
          ensureProject(
            root,
            provider !== "codex" ? path.basename(root) || sourceProject.title : sourceProject.title,
            provider,
          ),
        );
        if (!project) {
          hasUnavailableRoot = true;
          continue;
        }
        roots.set(importPathIdentity(root), root);
      }
      sourceProjects.set(sourceProject.id, {
        title: sourceProject.title,
        roots: [...roots.values()],
        hasUnavailableRoot,
      });
    }

    for (const session of catalog.sessions) {
      if (++sessionCount % 128 === 0) await setImmediate();
      if (!session.id.trim() || !isAbsoluteDirectory(session.cwd)) continue;
      const sourceHome = session.exportDir ? await canonical(session.exportDir) : store;
      const key = projectImportKey(provider, sourceHome, session.id);
      if (importedSessionKeys.has(key)) continue;
      const cwd = await availableImportEntry(() => canonical(session.cwd));
      if (!cwd) continue;
      const sourceProject =
        provider === "codex" && session.projectId
          ? sourceProjects.get(session.projectId)
          : undefined;
      // A generated empty workspace never inherits a parent checkout, even
      // when the server data directory is under an existing project.
      let root: string | undefined = session.unassigned ? cwd : undefined;
      if (sourceProject?.roots.length === 1 && !sourceProject.hasUnavailableRoot) {
        // Explicit assignment survives even after a temporary worktree has been deleted.
        root = sourceProject.roots[0];
      } else if (sourceProject?.roots.length) {
        root = mostSpecificRoot(sourceProject.roots, cwd);
        if (!root) {
          const git = await availableImportEntry(() => gitWorkspace(cwd));
          if (git === undefined) continue;
          if (git?.worktree) {
            const originalCwd = path.join(git.root, path.relative(git.worktree, cwd));
            root = mostSpecificRoot(sourceProject.roots, originalCwd);
          }
        }
      }
      const assigned = sourceProject !== undefined && root !== undefined;
      if (!root) root = await availableImportEntry(() => derivedWorkspace(cwd));
      if (!root) continue;
      const title = assigned ? sourceProject!.title : path.basename(root) || root;
      const project = await availableImportEntry(() => ensureProject(root, title, provider));
      if (!project) continue;
      project.threads.push({
        ...session,
        physicalCwd: cwd,
        key,
        provider,
        ...(providerInstanceId !== undefined ? { providerInstanceId } : {}),
        sourceHome,
      });
      importedSessionKeys.add(key);
    }
  }

  // Known folders a moved project may sit next to: saved Synara projects and
  // discovered projects whose folder still exists.
  const knownRoots = new Map<string, string>();
  for (const project of existingByRoot.values())
    knownRoots.set(importPathIdentity(project.workspaceRoot), project.workspaceRoot);
  for (const project of projects.values())
    if (project.directoryExists)
      knownRoots.set(importPathIdentity(project.workspaceRoot), project.workspaceRoot);

  for (const project of projects.values()) {
    project.providers = project.providers.toSorted();
    project.threads = project.threads.toSorted(compareImportThreads);
    project.lastActiveAt = project.threads[0]?.updatedAt ?? null;
    const worktrees = new Set<string>();
    for (const cwd of new Set(project.threads.map((thread) => thread.cwd))) {
      const git = await availableImportEntry(() =>
        canonical(cwd).then((physical) => gitWorkspace(physical)),
      );
      if (git?.worktree) worktrees.add(importPathIdentity(git.worktree));
    }
    project.worktreeCount = worktrees.size;
    if (!project.directoryExists) {
      project.suggestedWorkspaceRoot = await suggestMovedWorkspaceRoot(
        project.workspaceRoot,
        [...knownRoots.values()],
        directoryExists,
      );
    }
  }
  return [...projects.values()].toSorted(
    (left, right) =>
      (right.lastActiveAt ?? "").localeCompare(left.lastActiveAt ?? "") ||
      left.title.localeCompare(right.title) ||
      left.key.localeCompare(right.key),
  );
}

/** Newest first, then by key for a stable page boundary. */
export function compareImportThreads(
  left: { readonly updatedAt: string; readonly key: string },
  right: { readonly updatedAt: string; readonly key: string },
): number {
  return right.updatedAt.localeCompare(left.updatedAt) || left.key.localeCompare(right.key);
}

// Never guess beyond one same-named sibling of a known folder: two candidates
// are ambiguous and yield no suggestion.
async function suggestMovedWorkspaceRoot(
  missingRoot: string,
  knownRoots: ReadonlyArray<string>,
  directoryExists: (value: string) => Promise<boolean>,
): Promise<string | null> {
  const name = path.basename(missingRoot);
  if (!name) return null;
  const missingIdentity = importPathIdentity(missingRoot);
  const candidates = new Map<string, string>();
  for (const root of knownRoots) {
    const candidate = path.join(path.dirname(root), name);
    const identity = importPathIdentity(candidate);
    if (identity === missingIdentity || candidates.has(identity)) continue;
    if (await availableImportEntry(() => directoryExists(candidate)))
      candidates.set(identity, candidate);
  }
  return candidates.size === 1 ? [...candidates.values()][0]! : null;
}
