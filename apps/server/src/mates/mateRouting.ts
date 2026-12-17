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
  readonly ownerId: string | null;
  readonly reason: "path" | "project" | "tie" | "none";
  readonly tied: readonly string[];
}

interface Fit {
  readonly paths: number;
  readonly projects: number;
}

const compare = (left: Fit, right: Fit) =>
  left.paths !== right.paths ? left.paths - right.paths : left.projects - right.projects;

export function mateGlobSpecificity(glob: string): number {
  const segments = glob.trim().replace(/^\.\//, "").replace(/\/+$/, "").split("/").filter(Boolean);
  let count = 0;
  for (const segment of segments) {
    if (/[*?]/.test(segment)) break;
    count += 1;
  }
  return count;
}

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
