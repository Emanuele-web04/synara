// FILE: mateRouting.ts
// Purpose: Fixed owner rules for work (HoloBot's bots/route.rs): which mate owns work in a project,
//          optionally naming the files or folders it touches. SynMate's routing, a hand-off without
//          a mateId and the "owns <project>" marks in SynMate's roster all use it, so the same work
//          always goes to the same mate.
// Layer: Pure domain logic (no I/O)
// Exports: resolveMateOwner, mateGlobSpecificity, projectsOwnedBy
//
// A mate fits work in project `projectId` when:
// - the work names paths and one of its globs covers one of them, its scope holding the project
//   ("all" or named);
// - or its scope names the project and it has no globs (the whole repository). A scope of "all"
//   fits everywhere alike, so it owns no project as a whole; a mate that works on some paths only
//   does not own what may be anywhere in the repository.
// The most specific fit wins: a glob that covers a named path (the glob with more literal folders
// first, then a scope that names the project before "all") before the whole repository. Mates
// have no Lead setting, so a scope that names the project is the strongest project-level claim.
// Two fits equally specific, or none: SynMate (it can route the work on), never a guess.

import { mateScopePathMatches } from "@synara/shared/mates";

export interface RoutableMate {
  readonly id: string;
  readonly kind: "main" | "mate";
  readonly scope: {
    readonly projects: "all" | readonly string[];
    readonly paths: readonly string[];
  };
}

export interface MateOwner {
  /** The mate that owns the work; null when it is SynMate's (none fits, or several tie). */
  readonly ownerId: string | null;
  /** Why: a covering glob, a scope that names the project, a tie, or no fit. */
  readonly reason: "path" | "project" | "tie" | "none";
  /** The mates that fit equally well on a tie. */
  readonly tied: readonly string[];
}

interface Fit {
  /** 0: the whole repository; 1 + literal folders of the best covering glob otherwise. */
  readonly paths: number;
  /** 2: the scope names the project; 1: "all". */
  readonly projects: number;
}

const compare = (left: Fit, right: Fit) =>
  left.paths !== right.paths ? left.paths - right.paths : left.projects - right.projects;

/**
 * How many folders a glob names before its first wildcard: `apps/web/**` → 2, `apps/web/ui/` → 3,
 * `**\/*.ts` → 0. More literal folders is a narrower, more specific scope.
 */
export function mateGlobSpecificity(glob: string): number {
  const segments = glob.trim().replace(/^\.\//, "").replace(/\/+$/, "").split("/").filter(Boolean);
  let count = 0;
  for (const segment of segments) {
    if (/[*?]/.test(segment)) break;
    count += 1;
  }
  return count;
}

/** Whether `glob` covers `path`, a file or a folder (a folder counts when its contents do). */
function covers(glob: string, path: string): boolean {
  const normalized = path.trim().replace(/\\/g, "/").replace(/^\.\//, "").replace(/\/+$/, "");
  if (!normalized) return false;
  return (
    mateScopePathMatches(normalized, [glob]) || mateScopePathMatches(`${normalized}/_`, [glob])
  );
}

function fit(mate: RoutableMate, projectId: string, paths: readonly string[]): Fit | null {
  const projects =
    mate.scope.projects === "all" ? 1 : mate.scope.projects.includes(projectId) ? 2 : 0;
  if (projects === 0) return null;
  const globs = mate.scope.paths.filter((glob) => glob.trim().length > 0);
  if (globs.length === 0) return projects === 2 ? { paths: 0, projects } : null;
  if (paths.length === 0) return null;
  let best = -1;
  for (const glob of globs) {
    if (paths.some((path) => covers(glob, path))) {
      best = Math.max(best, mateGlobSpecificity(glob));
    }
  }
  return best < 0 ? null : { paths: 1 + best, projects };
}

/**
 * The mate that owns work in `projectId` touching `paths` (repository-relative; empty when the
 * work names none). SynMate itself is never an owner: no fit or a tie leaves the work to it.
 */
export function resolveMateOwner(input: {
  readonly mates: readonly RoutableMate[];
  readonly projectId: string;
  readonly paths?: readonly string[];
}): MateOwner {
  const paths = (input.paths ?? []).filter((path) => path.trim().length > 0);
  let top: Fit | null = null;
  let found: RoutableMate[] = [];
  for (const mate of input.mates) {
    if (mate.kind === "main") continue;
    const candidate = fit(mate, input.projectId, paths);
    if (!candidate) continue;
    const order = top === null ? 1 : compare(candidate, top);
    if (order > 0) {
      top = candidate;
      found = [mate];
    } else if (order === 0) {
      found.push(mate);
    }
  }
  if (found.length === 0 || top === null) return { ownerId: null, reason: "none", tied: [] };
  if (found.length > 1) {
    return { ownerId: null, reason: "tie", tied: found.map((mate) => mate.id) };
  }
  return {
    ownerId: found[0]!.id,
    reason: top.paths > 0 ? "path" : "project",
    tied: [],
  };
}

/**
 * For each mate, the projects of `projectIds` it owns as a whole (work naming no path), in the
 * order given. SynMate's roster marks these and its own tasks there get a hint to hand them over.
 */
export function projectsOwnedBy(input: {
  readonly mates: readonly RoutableMate[];
  readonly projectIds: readonly string[];
}): ReadonlyMap<string, readonly string[]> {
  const owned = new Map<string, string[]>();
  for (const projectId of input.projectIds) {
    const { ownerId } = resolveMateOwner({ mates: input.mates, projectId });
    if (ownerId === null) continue;
    owned.set(ownerId, [...(owned.get(ownerId) ?? []), projectId]);
  }
  return owned;
}
