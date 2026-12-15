import { ACCOUNT_MIGRATION_LINEAGES } from "../apps/server/src/persistence/AccountMigrationLineage.ts";

import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const migrationsFile = "apps/server/src/persistence/Migrations.ts";

export interface MigrationLineageEntry {
  readonly id: number;
  readonly name: string;
}

export interface MigrationLineageViolation {
  readonly id: number;
  readonly releasedName: string;
  readonly currentName: string | null;
}

export interface MigrationLineageAllowance {
  readonly id: number;
  readonly name: string;
}

const HANDLED_RELEASED_DIVERGENCES: readonly MigrationLineageAllowance[] = [
  ...ACCOUNT_MIGRATION_LINEAGES.flatMap(({ prefix, tail }) =>
    tail.map((name, index) => ({ id: prefix + index + 1, name })),
  ),
  // `LAST_SHARED_LINEAGE_MIGRATION_ID` is 16 because divergences above it take the replay path, and every later migration is idempotent.
  { id: 17, name: "ProjectionThreadsArchivedAt" },
  { id: 18, name: "ProjectionThreadsArchivedAtIndex" },
  // Renamed in place during the Synara identity cutover; the reconciler renames the tracker row back whenever the rows below are canonical.
  { id: 32, name: "ReconcileLegacyT3SchemaImport" },
];

const entriesBlockPattern = /export const migrationEntries\s*=\s*\[([\s\S]*?)\]\s*as const;/u;
const entryPattern = /\[\s*(\d+)\s*,\s*"([^"]+)"/gu;
const aliasesBlockPattern = /export const MIGRATION_LINEAGE_ALIASES[^=]*=\s*\[([\s\S]*?)\n\];/u;
const aliasPattern = /historicalId:\s*(\d+),\s*(?:\/\/[^\n]*\n\s*)*historicalName:\s*"([^"]+)"/gu;

export function parseMigrationLineage(source: string): MigrationLineageEntry[] {
  const block = entriesBlockPattern.exec(source);
  if (block === null || block[1] === undefined) {
    throw new Error(`Could not locate the migrationEntries array in ${migrationsFile}.`);
  }
  const entries: MigrationLineageEntry[] = [];
  for (const match of block[1].matchAll(entryPattern)) {
    entries.push({ id: Number(match[1]), name: match[2]! });
  }
  if (entries.length === 0) {
    throw new Error(`Parsed zero migrations from ${migrationsFile}; the guard cannot verify it.`);
  }
  return entries;
}

export function parseMigrationLineageAllowances(source: string): MigrationLineageAllowance[] {
  const block = aliasesBlockPattern.exec(source);
  if (block === null || block[1] === undefined) {
    return [];
  }
  return [...block[1].matchAll(aliasPattern)].map((match) => ({
    id: Number(match[1]),
    name: match[2]!,
  }));
}

export function findLineageStructureViolations(
  entries: readonly MigrationLineageEntry[],
): string[] {
  const problems: string[] = [];
  const seen = new Map<number, string>();
  let previousId = 0;
  for (const entry of entries) {
    const duplicate = seen.get(entry.id);
    if (duplicate !== undefined) {
      problems.push(
        `Migration ${entry.id} is declared twice ("${duplicate}" and "${entry.name}").`,
      );
    }
    seen.set(entry.id, entry.name);
    if (entry.id <= previousId) {
      problems.push(`Migration ${entry.id} ("${entry.name}") is out of ascending order.`);
    }
    previousId = entry.id;
  }
  return problems;
}

export function findReleasedLineageViolations(
  released: readonly MigrationLineageEntry[],
  current: readonly MigrationLineageEntry[],
  allowances: readonly MigrationLineageAllowance[] = [],
): MigrationLineageViolation[] {
  const currentNamesById = new Map(current.map((entry) => [entry.id, entry.name]));
  const allowed = new Set(allowances.map((allowance) => `${allowance.id}:${allowance.name}`));
  const violations: MigrationLineageViolation[] = [];
  for (const entry of released) {
    const currentName = currentNamesById.get(entry.id);
    if (currentName === entry.name) continue;
    if (allowed.has(`${entry.id}:${entry.name}`)) continue;
    violations.push({
      id: entry.id,
      releasedName: entry.name,
      currentName: currentName ?? null,
    });
  }
  return violations;
}

function git(args: readonly string[]): { readonly status: number; readonly stdout: string } {
  const result = spawnSync("git", [...args], { cwd: repoRoot, encoding: "utf8" });
  return { status: result.status ?? 1, stdout: result.stdout ?? "" };
}

const defaultListTags = (pattern: string): readonly string[] => {
  const result = git(["tag", "--list", pattern, "--sort=-v:refname"]);
  return result.status === 0
    ? result.stdout
        .split("\n")
        .map((tag) => tag.trim())
        .filter(Boolean)
    : [];
};

type MigrationLineageFamily = "shared" | "remote";
const releaseVersionPattern = /^\d+\.\d+\.\d+(?:-(beta|remote)\.\d+)?$/u;
const remoteReleaseTagPattern = /^v\d+\.\d+\.\d+-remote\.\d+$/u;

export function resolveMigrationLineageFamily(
  serverVersion: unknown,
  desktopVersion: unknown,
): MigrationLineageFamily {
  if (typeof serverVersion !== "string" || serverVersion !== desktopVersion) {
    throw new Error("Migration lineage requires matching server and desktop package versions.");
  }
  const version = releaseVersionPattern.exec(serverVersion);
  if (version === null) {
    throw new Error(
      `Cannot determine the migration lineage family for version "${serverVersion}".`,
    );
  }
  return version[1] === "remote" ? "remote" : "shared";
}

function currentMigrationLineageFamily(): MigrationLineageFamily {
  const versionAt = (path: string): unknown =>
    (JSON.parse(readFileSync(resolve(repoRoot, path), "utf8")) as { version?: unknown }).version;
  return resolveMigrationLineageFamily(
    versionAt("apps/server/package.json"),
    versionAt("apps/desktop/package.json"),
  );
}

/** Keep legacy non-Remote tag shapes (including v0.0.18.1) in shared history; Stable includes retired Beta tags. */
export function resolveReleaseTags(
  listTags: (pattern: string) => readonly string[] = defaultListTags,
  family: MigrationLineageFamily = currentMigrationLineageFamily(),
): string[] {
  return listTags("v[0-9]*").filter(
    (tag) => remoteReleaseTagPattern.test(tag) === (family === "remote"),
  );
}

interface TaggedViolation {
  readonly violation: MigrationLineageViolation;
  readonly tags: string[];
}

export function groupViolationsByPair(
  perTag: ReadonlyArray<{
    readonly tag: string;
    readonly violations: readonly MigrationLineageViolation[];
  }>,
): TaggedViolation[] {
  const grouped = new Map<string, TaggedViolation>();
  for (const { tag, violations } of perTag) {
    for (const violation of violations) {
      const key = `${violation.id}:${violation.releasedName}`;
      const existing = grouped.get(key);
      if (existing) {
        existing.tags.push(tag);
        continue;
      }
      grouped.set(key, { violation, tags: [tag] });
    }
  }
  return [...grouped.values()].toSorted((left, right) => left.violation.id - right.violation.id);
}

function main(): void {
  const currentSource = readFileSync(resolve(repoRoot, migrationsFile), "utf8");
  const currentEntries = parseMigrationLineage(currentSource);
  const allowances = [
    ...parseMigrationLineageAllowances(currentSource),
    ...HANDLED_RELEASED_DIVERGENCES,
  ];

  const structureProblems = findLineageStructureViolations(currentEntries);
  if (structureProblems.length > 0) {
    console.error("Migration lineage is malformed:");
    for (const problem of structureProblems) console.error(`- ${problem}`);
    process.exitCode = 1;
    return;
  }

  const family = currentMigrationLineageFamily();
  const tags = resolveReleaseTags(defaultListTags, family);
  if (tags.length === 0) {
    console.warn(
      `Migration lineage check skipped: no ${family} release tags are available in this checkout. ` +
        "Fetch tags (actions/checkout with fetch-depth: 0) to enable it.",
    );
    return;
  }

  const checked: string[] = [];
  const skipped: string[] = [];
  const perTag: Array<{ tag: string; violations: readonly MigrationLineageViolation[] }> = [];
  for (const tag of tags) {
    const released = git(["show", `${tag}:${migrationsFile}`]);
    if (released.status !== 0) {
      skipped.push(tag);
      continue;
    }
    let releasedEntries: MigrationLineageEntry[];
    try {
      releasedEntries = parseMigrationLineage(released.stdout);
    } catch {
      skipped.push(tag);
      continue;
    }
    checked.push(tag);
    const violations = findReleasedLineageViolations(releasedEntries, currentEntries, allowances);
    if (violations.length > 0) perTag.push({ tag, violations });
  }

  if (checked.length === 0) {
    console.warn(
      `Migration lineage check skipped: ${migrationsFile} is not readable at any of the ` +
        `${tags.length} release tags. Fetch full history to enable it.`,
    );
    return;
  }

  const skippedNote = skipped.length === 0 ? "" : ` (${skipped.length} unreadable tags skipped)`;
  if (perTag.length === 0) {
    console.log(
      `Migration lineage check passed: all migrations shipped across ${checked.length} ${family} release ` +
        `tags (${checked[checked.length - 1]}..${checked[0]}) keep their released (id, name)` +
        `${skippedNote}.`,
    );
    return;
  }

  console.error(
    "Migration lineage changed for migrations that were already shipped. " +
      "Released (id, name) pairs are recorded in every user's effect_sql_migrations table; " +
      "changing one makes the reconciler treat those databases as a foreign lineage and replay " +
      "their schema. Append a new migration instead of renumbering or renaming a shipped one, " +
      "or declare a reviewed MIGRATION_LINEAGE_ALIASES entry if the change already shipped.",
  );
  for (const { violation, tags: shippedIn } of groupViolationsByPair(perTag)) {
    console.error(
      `- migration ${violation.id}: ${shippedIn.join(", ")} shipped ` +
        `"${violation.releasedName}", ${migrationsFile} now has ${
          violation.currentName === null ? "no entry" : `"${violation.currentName}"`
        }.`,
    );
  }
  process.exitCode = 1;
}

if (import.meta.main) main();
