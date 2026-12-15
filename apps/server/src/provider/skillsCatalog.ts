// FILE: skillsCatalog.ts
// Purpose: Generic Agent Skill discovery primitives (frontmatter parsing, SKILL.md
//          walking) plus the unified cross-provider skills catalog backing Synara
//          portable skills. Aggregates `~/.synara/skills` with every provider-native
//          skills folder, deduping by name with provider-native copies winning for
//          the active provider.
// Layer: Server provider discovery helper
// Exports: parseSkillFrontmatter, collectSkillsFromRoots, discoverSkillsCatalog,
//          mergeSkillsIntoCatalog, filterHiddenSkills, ensureSynaraSkillsDir

import { constants, type Stats } from "node:fs";
import * as fs from "node:fs/promises";
import { createRequire } from "node:module";
import * as nodePath from "node:path";

import type {
  ProviderKind,
  ProviderSkillDescriptor,
  SkillsServerSettings,
} from "@synara/contracts";
import { SKILL_NAME_MAX_LENGTH, SKILL_FILE_MAX_BYTES } from "@synara/contracts";
import { supportsPosixPermissions } from "@synara/shared/filesystemPlatform";
import {
  disabledSkillNameSets,
  skillHasGlobalCopy,
  normalizeSkillName,
} from "@synara/shared/skills";

import { resolveRealPathWithinRoot } from "../workspace/realPathContainment.ts";
import { discoverClaudePluginSkillRoots } from "./claudePluginSkills.ts";

let cachedYaml: typeof import("yaml") | undefined;
function loadYamlSync(): typeof import("yaml") {
  if (!cachedYaml) {
    const mod = createRequire(import.meta.url)("yaml") as
      | typeof import("yaml")
      | { readonly default: typeof import("yaml") };
    cachedYaml = "parse" in mod ? mod : mod.default;
  }
  return cachedYaml;
}

type FrontmatterValue = string | boolean;

export interface SkillRoot {
  readonly path: string;
  readonly scope: string;
  /** Native origin (synara, codex, claude, ...). Project roots keep their origin. */
  readonly origin?: string;
  readonly kind?: "home" | "project" | "plugin";
  readonly writable?: boolean;
  readonly includeMarkdownFiles?: boolean;
  /** Prefix used by plugin-provided skills whose native invocation is namespaced. */
  readonly namespace?: string;
  /** Provider-owned plugin caches should not traverse linked content outside the install. */
  readonly followSymlinks?: boolean;
}

// ── Frontmatter parsing ──────────────────────────────────────────────

function stripYamlQuotes(value: string): string {
  const trimmed = value.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

function parseYamlScalar(value: string): FrontmatterValue {
  const unquoted = stripYamlQuotes(value);
  const normalized = unquoted.toLowerCase();
  if (normalized === "true") return true;
  if (normalized === "false") return false;
  return unquoted;
}

// Some skills keep their short description under `metadata:`, which the line reader used to pick up.
function readMetadataShortDescription(parsed: object): string | undefined {
  const metadata = (parsed as { metadata?: unknown }).metadata;
  if (typeof metadata !== "object" || metadata === null) {
    return undefined;
  }
  const value = (metadata as Record<string, unknown>)["short-description"];
  return typeof value === "string" ? value.trim() : undefined;
}

// Reads Agent Skills frontmatter as YAML so block scalars (`description: >-`) and nested maps
// parse correctly. Frontmatter that is not valid YAML falls back to the lenient line reader.
export function parseSkillFrontmatter(markdown: string): Record<string, FrontmatterValue> {
  const normalized = markdown.replace(/^\uFEFF/u, "").replace(/\r\n/g, "\n");
  const match = /^---[ \t]*\n([\s\S]*?)\n---[ \t]*(?:\n|$)/.exec(normalized);
  if (!match) {
    return {};
  }
  const block = match[1] ?? "";

  // Very wide, flat mappings need no YAML syntax tree. Only take this path for
  // unambiguous plain strings. Quotes, comments, typed values, nested mappings
  // and multiline scalars still go through the YAML parser.
  if (block.length > 65536) {
    const flat: Record<string, FrontmatterValue> = {};
    let simple = true;
    for (const line of block.split("\n")) {
      const fields = /^([a-zA-Z][a-zA-Z0-9_-]*): +([a-zA-Z][a-zA-Z0-9 _-]*)$/u.exec(line);
      if (!fields || /^(?:true|false|null)$/iu.test(fields[2]!.trim())) {
        simple = false;
        break;
      }
      flat[fields[1]!] = fields[2]!.trim();
    }
    if (simple) return flat;
  }
  try {
    // Skill files can come from untrusted repositories: `uniqueKeys: false` skips the quadratic
    // duplicate-key check, and `logLevel: "error"` keeps unusual tags from printing process warnings.
    const parsed: unknown = loadYamlSync().parse(block, { uniqueKeys: false, logLevel: "error" });
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
      const record: Record<string, FrontmatterValue> = {};
      for (const [key, value] of Object.entries(parsed)) {
        if (typeof value === "string") {
          record[key] = value.trim();
        } else if (typeof value === "boolean") {
          record[key] = value;
        }
      }
      const shortDescription = readMetadataShortDescription(parsed);
      if (shortDescription !== undefined && record["short-description"] === undefined) {
        record["short-description"] = shortDescription;
      }
      return record;
    }
  } catch {
    // Not valid YAML: use the line reader below.
  }

  const record: Record<string, FrontmatterValue> = {};
  for (const line of block.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) {
      continue;
    }
    const separatorIndex = trimmed.indexOf(":");
    if (separatorIndex <= 0) {
      continue;
    }
    const key = trimmed.slice(0, separatorIndex).trim();
    const value = trimmed.slice(separatorIndex + 1).trim();
    if (!key || !value) {
      continue;
    }
    record[key] = parseYamlScalar(value);
  }
  return record;
}

function readStringField(
  frontmatter: Record<string, FrontmatterValue>,
  keys: ReadonlyArray<string>,
): string | undefined {
  for (const key of keys) {
    const value = frontmatter[key];
    if (typeof value === "string" && value.trim().length > 0) {
      return value.trim();
    }
  }
  return undefined;
}

function readBooleanField(
  frontmatter: Record<string, FrontmatterValue>,
  keys: ReadonlyArray<string>,
): boolean | undefined {
  for (const key of keys) {
    const value = frontmatter[key];
    if (typeof value === "boolean") {
      return value;
    }
  }
  return undefined;
}

// ── Filesystem walking ───────────────────────────────────────────────

export function ancestorsFromDeepest(cwd: string): string[] {
  const resolved = nodePath.resolve(cwd);
  const ancestors: string[] = [];
  let current = resolved;
  while (true) {
    ancestors.push(current);
    const parent = nodePath.dirname(current);
    if (parent === current) {
      return ancestors;
    }
    current = parent;
  }
}

async function readdirOrEmpty(path: string): Promise<import("node:fs").Dirent[]> {
  try {
    return await fs.readdir(path, { withFileTypes: true });
  } catch {
    return [];
  }
}

async function isWalkableSkillDirectory(
  parentPath: string,
  dirent: import("node:fs").Dirent,
  followSymlinks: boolean,
): Promise<boolean> {
  if (dirent.isDirectory()) {
    return true;
  }
  if (!followSymlinks || !dirent.isSymbolicLink()) {
    return false;
  }
  try {
    return (await fs.stat(nodePath.join(parentPath, dirent.name))).isDirectory();
  } catch {
    return false;
  }
}

// Skills may be nested one namespace deep, e.g. `.cursor/skills/skills-sh/find-skills`.
// Subdirectories are visited concurrently but results are flattened in sorted name
// order so name-dedup always picks the same winner across runs. Provider skill
// folders may be symlinked, so directory checks intentionally follow symlinks.
async function isReadableMarkdownFile(
  parentPath: string,
  dirent: import("node:fs").Dirent,
  followSymlinks: boolean,
): Promise<boolean> {
  if (!dirent.name.toLowerCase().endsWith(".md") || dirent.name.toLowerCase() === "skill.md") {
    return false;
  }
  if (dirent.isFile()) {
    return true;
  }
  return (
    followSymlinks &&
    dirent.isSymbolicLink() &&
    isLinkedSkillMarkdown(parentPath, nodePath.join(parentPath, dirent.name))
  );
}

async function isLinkedSkillMarkdown(root: string, file: string): Promise<boolean> {
  try {
    const target = await resolveRealPathWithinRoot(root, file);
    return (
      target !== null && target.toLowerCase().endsWith(".md") && (await fs.stat(target)).isFile()
    );
  } catch {
    return false;
  }
}

// App-managed trash and tooling directories must never become skill roots.
// `.system` stays scanned because Codex keeps built-in skills there.
const SKILL_WALK_SKIP_DIR_NAMES = new Set([
  ".git",
  ".hg",
  ".svn",
  ".trash",
  "node_modules",
  "__MACOSX",
]);

export const SKILL_STAGE_PREFIX = ".skill-stage-";
export function skipSkillDirectory(name: string) {
  return SKILL_WALK_SKIP_DIR_NAMES.has(name) || name.startsWith(SKILL_STAGE_PREFIX);
}

// Callers open with their own link policy and check the size limit before allocation.
export async function readStableSkillBytes(handle: fs.FileHandle, stat: Stats) {
  const bytes = Buffer.alloc(stat.size);
  let offset = 0;
  while (offset < bytes.length) {
    const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset);
    if (!bytesRead) return null;
    offset += bytesRead;
  }
  const after = await handle.stat();
  return after.size === stat.size && after.mtimeMs === stat.mtimeMs ? bytes : null;
}

export async function readDiscoveryFile(path: string, limit = SKILL_FILE_MAX_BYTES) {
  const handle = await fs
    .open(path, constants.O_RDONLY | (supportsPosixPermissions() ? constants.O_NONBLOCK : 0))
    .catch(() => null);
  if (!handle) return null;
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > limit) return null;
    const bytes = await readStableSkillBytes(handle, stat);
    return bytes ? { bytes, stat } : null;
  } catch {
    return null;
  } finally {
    await handle.close().catch(() => undefined);
  }
}

export async function collectSkillMarkdownPaths(
  rootPath: string,
  options?: {
    readonly includeMarkdownFiles?: boolean;
    readonly followSymlinks?: boolean;
  },
): Promise<string[]> {
  async function visit(dir: string, depth: number): Promise<string[]> {
    const skillPath = nodePath.join(dir, "SKILL.md");
    try {
      const stat = await fs.lstat(skillPath);
      if (
        stat.isFile() ||
        (stat.isSymbolicLink() &&
          options?.followSymlinks !== false &&
          (await isLinkedSkillMarkdown(rootPath, skillPath)))
      ) {
        return [skillPath];
      }
    } catch {
      // Keep walking; this directory may be a namespace rather than a skill.
    }

    if (depth >= 2) {
      return [];
    }

    const dirents = await readdirOrEmpty(dir);
    const directMarkdownFiles =
      depth === 0 && options?.includeMarkdownFiles
        ? (
            await Promise.all(
              dirents.map(async (dirent) => ({
                name: dirent.name,
                isMarkdownFile: await isReadableMarkdownFile(
                  dir,
                  dirent,
                  options?.followSymlinks !== false,
                ),
              })),
            )
          )
            .filter((entry) => entry.isMarkdownFile)
            .map((entry) => nodePath.join(dir, entry.name))
            .toSorted()
        : [];
    const subdirNames = (
      await Promise.all(
        dirents.map(async (dirent) => ({
          name: dirent.name,
          isDirectory: await isWalkableSkillDirectory(
            dir,
            dirent,
            options?.followSymlinks !== false,
          ),
        })),
      )
    )
      .filter((entry) => entry.isDirectory)
      .map((entry) => entry.name)
      .filter((name) => !skipSkillDirectory(name))
      .toSorted();
    const nested = await Promise.all(
      subdirNames.map((name) => visit(nodePath.join(dir, name), depth + 1)),
    );
    return [...directMarkdownFiles, ...nested.flat()];
  }

  return visit(rootPath, 0);
}

export function skillInvocationName(
  skillPath: string,
  frontmatter: Record<string, FrontmatterValue>,
  namespace?: string,
): string | null {
  const file = nodePath.parse(skillPath);
  const fallback = file.base.toLowerCase() === "skill.md" ? nodePath.basename(file.dir) : file.name;
  const name = readStringField(frontmatter, ["name"]) ?? fallback.trim();
  const invocation = namespace && !name.includes(":") ? `${namespace}:${name}` : name;
  return invocation.length <= SKILL_NAME_MAX_LENGTH &&
    skillNameKey(invocation).length <= SKILL_NAME_MAX_LENGTH
    ? invocation
    : null;
}

export async function readSkillDescriptor(input: {
  readonly skillPath: string;
  readonly scope: string;
  readonly origin?: string;
  readonly namespace?: string;
}): Promise<ProviderSkillDescriptor | null> {
  const file = await readDiscoveryFile(input.skillPath);
  if (!file) return null;
  const raw = file.bytes.toString("utf8");

  const frontmatter = parseSkillFrontmatter(raw);
  const name = skillInvocationName(input.skillPath, frontmatter, input.namespace);
  if (!name) return null;
  const description = readStringField(frontmatter, ["description"]);
  const displayName = readStringField(frontmatter, ["display-name", "displayName", "title"]);
  const shortDescription = readStringField(frontmatter, [
    "short-description",
    "shortDescription",
    "summary",
  ]);
  const disabled =
    readBooleanField(frontmatter, ["disable-model-invocation", "disableModelInvocation"]) === true;

  return {
    name,
    ...(description ? { description } : {}),
    path: input.skillPath,
    enabled: !disabled,
    scope: input.scope,
    ...(input.origin ? { origin: input.origin } : {}),
    ...(displayName || shortDescription
      ? {
          interface: {
            ...(displayName ? { displayName } : {}),
            ...(shortDescription ? { shortDescription } : {}),
          },
        }
      : {}),
  };
}

export const skillNameKey = normalizeSkillName;

async function collectSkillDescriptorsFromRoots(
  roots: ReadonlyArray<SkillRoot>,
): Promise<ProviderSkillDescriptor[]> {
  const skillsPerRoot = await Promise.all(
    roots.map(async (root) => {
      const skillPaths = await collectSkillMarkdownPaths(
        root.path,
        root.includeMarkdownFiles || root.followSymlinks === false
          ? {
              ...(root.includeMarkdownFiles ? { includeMarkdownFiles: true } : {}),
              ...(root.followSymlinks === false ? { followSymlinks: false } : {}),
            }
          : undefined,
      );
      // Limit open handles and full-file buffers for large provider folders.
      const descriptors: (ProviderSkillDescriptor | null)[] = [];
      const batchSize = 16;
      for (let index = 0; index < skillPaths.length; index += batchSize) {
        descriptors.push(
          ...(await Promise.all(
            skillPaths.slice(index, index + batchSize).map((skillPath) =>
              readSkillDescriptor({
                skillPath,
                scope: root.scope,
                ...(root.origin ? { origin: root.origin } : {}),
                ...(root.namespace ? { namespace: root.namespace } : {}),
              }),
            ),
          )),
        );
      }
      return descriptors.filter((skill) => skill !== null);
    }),
  );
  return skillsPerRoot.flat();
}

// Scans all roots concurrently, then dedupes by name in root order so earlier
// roots keep precedence. Within a root, SKILL.md path order is preserved.
export async function collectSkillsFromRoots(
  roots: ReadonlyArray<SkillRoot>,
): Promise<ProviderSkillDescriptor[]> {
  const allSkills = await collectSkillDescriptorsFromRoots(roots);
  const byName = new Map<string, ProviderSkillDescriptor>();
  for (const skill of allSkills) {
    const key = skillNameKey(skill.name);
    const survivor = byName.get(key);
    if (!survivor) {
      byName.set(key, skill);
      continue;
    }
    // Project roots are scanned first, so a project copy wins the dedupe and the
    // global copy behind it leaves the list. The fact that it exists is part of the
    // name's visibility, so the survivor has to carry it out of here.
    if (survivor.scope === "project" && skill.scope !== "project") {
      byName.set(key, { ...survivor, hasGlobalCopy: true });
    }
  }
  return [...byName.values()];
}

// ── Unified cross-provider catalog ───────────────────────────────────

export interface SkillsCatalogDiscoveryInput {
  /** Registered checkout for a managed worktree. Only portable skills fall back to it. */
  readonly projectCwd?: string | null;
  /** Optional workspace cwd; when present, project-level skill folders are included. */
  readonly cwd?: string | null;
  readonly homeDir: string;
  /** Active Claude profile; replaces only the Claude home origin. */
  readonly claudeConfigDir?: string | undefined;
  /** Synara base dir (usually `~/.synara`); skills live in `{base}/skills`. */
  readonly synaraBaseDir: string;
  /** Provider whose native copies should win when the same skill exists in several roots. */
  readonly provider?: ProviderKind | null;
  /** Settings needs every origin; composer/provider pickers keep one winner by name. */
  readonly includeDuplicateOrigins?: boolean;
  /** Bypass the short-lived discovery cache. */
  readonly forceReload?: boolean;
  /** Codex home override; skills live in `{codexHomePath}/skills`. */
  readonly codexHomePath?: string | null;
  /** Provider-configured Pi agent dir; skills live in `{piAgentDir}/skills`. */
  readonly piAgentDir?: string | null;
  /** Provider-configured Oh My Pi agent dir; skills live in `{ompAgentDir}/skills`. */
  readonly ompAgentDir?: string | null;
}

export interface SkillsCatalogRootInput extends SkillsCatalogDiscoveryInput {
  /** Native provider scans can opt out; the catalog itself always includes Synara. */
  readonly includeSynaraRoot?: boolean;
}

const HOME_ORIGIN_ORDER = [
  "synara",
  "codex",
  "claude",
  "cursor",
  "grok",
  "factory",
  "opencode",
  "pi",
  "devin",
  "omp",
  "agents",
] as const;
export type SkillsCatalogOrigin = (typeof HOME_ORIGIN_ORDER)[number] | "project";

// Composer skill pickers refetch aggressively (per keystroke, per provider); a
// short TTL absorbs that burst while still picking up new skill files quickly.
const SKILLS_CATALOG_CACHE_TTL_MS = 15_000;
const SKILLS_CATALOG_CACHE_MAX_ENTRIES = 64;

interface SkillsCatalogCacheEntry {
  readonly at: number;
  readonly skills: ReadonlyArray<ProviderSkillDescriptor>;
}

const skillsCatalogCache = new Map<string, SkillsCatalogCacheEntry>();
const skillsCatalogInflight = new Map<string, Promise<ReadonlyArray<ProviderSkillDescriptor>>>();
const ensuredSynaraSkillsDirs = new Set<string>();
let skillsCatalogGeneration = 0;

export function clearSkillsCatalogCacheForTests(): void {
  skillsCatalogGeneration += 1;
  skillsCatalogCache.clear();
  skillsCatalogInflight.clear();
  ensuredSynaraSkillsDirs.clear();
}

/** Drop cached scans after a skill file changes. In-flight scans cannot repopulate stale data. */
export function invalidateSkillsCatalogCache(): void {
  skillsCatalogGeneration += 1;
  skillsCatalogCache.clear();
  // A scan that started before the write would otherwise keep serving its
  // pre-write promise to the next caller for the same key.
  skillsCatalogInflight.clear();
}

export function synaraSkillsDir(synaraBaseDir: string): string {
  return nodePath.join(synaraBaseDir, "skills");
}

// Creates the portable skills folder on first use so users have a drop-in target.
export async function ensureSynaraSkillsDir(synaraBaseDir: string): Promise<string> {
  const dir = synaraSkillsDir(synaraBaseDir);
  if (ensuredSynaraSkillsDirs.has(dir)) {
    return dir;
  }
  try {
    await fs.mkdir(dir, { recursive: true });
    ensuredSynaraSkillsDirs.add(dir);
  } catch {
    // Discovery still works without the folder; reads simply return nothing.
  }
  return dir;
}

type SkillsHomeOrigin = (typeof HOME_ORIGIN_ORDER)[number];

interface SkillOriginRootSpec {
  readonly homeRoots: (input: SkillsCatalogDiscoveryInput) => string[];
  readonly projectRootNames: readonly string[];
}

const SKILL_ORIGIN_ROOTS = {
  synara: {
    homeRoots: (input) => [synaraSkillsDir(input.synaraBaseDir)],
    projectRootNames: [".synara"],
  },
  codex: {
    // Keep Synara's existing Codex-local root. Official Codex discovery uses
    // `.agents/skills`, which is represented separately by the shared origin.
    homeRoots: (input) => [
      nodePath.join(
        input.codexHomePath?.trim() || nodePath.join(input.homeDir, ".codex"),
        "skills",
      ),
    ],
    projectRootNames: [".codex"],
  },
  claude: {
    homeRoots: (input) => [
      nodePath.join(input.claudeConfigDir ?? nodePath.join(input.homeDir, ".claude"), "skills"),
    ],
    projectRootNames: [".claude"],
  },
  cursor: {
    homeRoots: (input) => [
      nodePath.join(input.homeDir, ".cursor", "skills-cursor"),
      nodePath.join(input.homeDir, ".cursor", "skills"),
    ],
    projectRootNames: [".cursor"],
  },
  grok: {
    homeRoots: (input) => [nodePath.join(input.homeDir, ".grok", "skills")],
    projectRootNames: [".grok"],
  },
  factory: {
    homeRoots: (input) => [nodePath.join(input.homeDir, ".factory", "skills")],
    projectRootNames: [".factory"],
  },
  opencode: {
    homeRoots: (input) => [nodePath.join(input.homeDir, ".config", "opencode", "skills")],
    projectRootNames: [".opencode"],
  },
  pi: {
    homeRoots: (input) => [
      nodePath.join(
        input.piAgentDir?.trim() || nodePath.join(input.homeDir, ".pi", "agent"),
        "skills",
      ),
    ],
    projectRootNames: [".pi"],
  },
  devin: {
    homeRoots: (input) => [
      ...(process.platform === "win32"
        ? [
            nodePath.join(input.homeDir, "AppData", "Roaming", "devin", "skills"),
            nodePath.join(input.homeDir, "AppData", "Roaming", "cognition", "skills"),
          ]
        : []),
      nodePath.join(input.homeDir, ".config", "devin", "skills"),
      nodePath.join(input.homeDir, ".config", "cognition", "skills"),
      nodePath.join(input.homeDir, ".codeium", "windsurf", "skills"),
      nodePath.join(input.homeDir, ".codeium", "windsurf-next", "skills"),
      nodePath.join(input.homeDir, ".codeium", "windsurf-insiders", "skills"),
      // Keep the original path as a compatibility fallback for early Devin CLI builds.
      nodePath.join(input.homeDir, ".devin", "skills"),
    ],
    projectRootNames: [".devin", ".cognition", ".windsurf"],
  },
  omp: {
    homeRoots: (input) => [
      nodePath.join(
        input.ompAgentDir?.trim() || nodePath.join(input.homeDir, ".omp", "agent"),
        "skills",
      ),
    ],
    projectRootNames: [".omp"],
  },
  agents: {
    homeRoots: (input) => [nodePath.join(input.homeDir, ".agents", "skills")],
    projectRootNames: [".agents"],
  },
} as const satisfies Record<SkillsHomeOrigin, SkillOriginRootSpec>;

const PROVIDER_SKILL_ORIGIN_PREFERENCES = {
  codex: ["codex", "agents"],
  claudeAgent: ["claude"],
  cursor: ["cursor", "agents", "claude", "codex"],
  antigravity: ["agents"],
  grok: ["grok", "claude", "agents"],
  droid: ["factory", "agents", "claude", "codex"],
  opencode: ["opencode", "claude", "agents"],
  pi: ["pi", "agents"],
  devin: ["devin", "claude", "agents"],
  omp: ["omp", "agents"],
} as const satisfies Partial<Record<ProviderKind, readonly SkillsHomeOrigin[]>>;

function homeRootsForOrigin(
  origin: SkillsHomeOrigin,
  input: SkillsCatalogDiscoveryInput,
): string[] {
  return SKILL_ORIGIN_ROOTS[origin].homeRoots(input);
}

function projectRootNamesForOrigin(origin: SkillsHomeOrigin): readonly string[] {
  return SKILL_ORIGIN_ROOTS[origin].projectRootNames;
}

// Native copies first so an agent keeps using its own skill, then Synara as the
// portable fallback, then the remaining provider homes for cross-provider reuse.
function preferredOriginsForProvider(
  provider: ProviderKind | null | undefined,
): ReadonlyArray<SkillsHomeOrigin> {
  return provider ? (PROVIDER_SKILL_ORIGIN_PREFERENCES[provider] ?? []) : [];
}

function orderedOriginsForProvider(
  provider: ProviderKind | null | undefined,
  includeSynaraRoot = true,
  includeRemainingOrigins = true,
): SkillsHomeOrigin[] {
  const preferred = preferredOriginsForProvider(provider);
  const ordered = [...preferred];
  if (includeSynaraRoot && !ordered.includes("synara")) {
    ordered.push("synara");
  }
  if (!includeRemainingOrigins) {
    return ordered.filter((origin) => includeSynaraRoot || origin !== "synara");
  }
  for (const origin of HOME_ORIGIN_ORDER) {
    if (!includeSynaraRoot && origin === "synara") {
      continue;
    }
    if (!ordered.includes(origin)) {
      ordered.push(origin);
    }
  }
  return ordered;
}

function rootsForOrderedOrigins(
  input: SkillsCatalogRootInput,
  orderedOrigins: ReadonlyArray<SkillsHomeOrigin>,
): SkillRoot[] {
  const homeRoots = orderedOrigins.flatMap((origin) =>
    homeRootsForOrigin(origin, input).map((path) => ({
      path,
      scope: origin,
      origin,
      kind: "home" as const,
      writable: origin === "synara",
      ...(origin === "pi" || origin === "omp" ? { includeMarkdownFiles: true } : {}),
    })),
  );
  const homeRootPaths = new Set(homeRoots.map((root) => nodePath.resolve(root.path)));
  // A profile override replaces the default Claude home even if its path is
  // seen again while walking the project ancestors.
  if (input.claudeConfigDir) {
    homeRootPaths.add(nodePath.resolve(input.homeDir, ".claude", "skills"));
  }

  // A different desktop flavor may own the default home directory.
  homeRootPaths.add(nodePath.resolve(input.homeDir, ".synara", "skills"));
  const projectRoots: SkillRoot[] = [];
  const cwd = input.cwd?.trim();
  if (cwd) {
    for (const ancestor of ancestorsFromDeepest(cwd)) {
      const seenRootNames = new Set<string>();
      for (const origin of orderedOrigins) {
        for (const rootName of projectRootNamesForOrigin(origin)) {
          if (seenRootNames.has(rootName)) {
            continue;
          }
          seenRootNames.add(rootName);
          const rootPath = nodePath.join(ancestor, rootName, "skills");
          // A cwd under the home dir reaches the home skill folders as
          // "project ancestors"; skip them here so each folder is scanned once
          // and keeps its true origin scope. Precedence is unchanged because
          // project and home roots share the same origin ordering.
          if (homeRootPaths.has(nodePath.resolve(rootPath))) {
            continue;
          }
          projectRoots.push({
            path: rootPath,
            scope: "project",
            origin,
            kind: "project",
            writable: origin === "synara",
            ...(origin === "pi" || origin === "omp" ? { includeMarkdownFiles: true } : {}),
          });
        }
      }
    }
  }

  if (input.projectCwd && orderedOrigins.includes("synara")) {
    const path = nodePath.resolve(input.projectCwd, ".synara", "skills");
    if (!homeRootPaths.has(path) && !projectRoots.some((root) => root.path === path)) {
      projectRoots.push({
        path,
        scope: "project",
        origin: "synara",
        kind: "project",
        writable: false,
      });
    }
  }
  return [...projectRoots, ...homeRoots];
}

// A canonical workspace can reach the same home folder under a different
// spelling (e.g. /private/tmp vs /tmp). Compare physical paths only for
// identity, keeping the configured path and permissions on the home root.
async function excludeProjectAliasesOfHome(roots: SkillRoot[]): Promise<SkillRoot[]> {
  if (!roots.some((root) => root.kind === "project")) return roots;
  const paths = await Promise.all(
    roots.map((root) => fs.realpath(root.path).catch(() => nodePath.resolve(root.path))),
  );
  const homePaths = new Set(paths.filter((_, index) => roots[index]?.kind === "home"));
  return roots.filter((root, index) => root.kind !== "project" || !homePaths.has(paths[index]!));
}

async function catalogRootsWithPlugins(input: SkillsCatalogDiscoveryInput): Promise<SkillRoot[]> {
  const roots = await excludeProjectAliasesOfHome(skillsCatalogRoots(input));
  const pluginRoots = (
    await discoverClaudePluginSkillRoots({
      homeDir: input.homeDir,
      ...(input.claudeConfigDir ? { claudeConfigDir: input.claudeConfigDir } : {}),
      ...(input.cwd ? { cwd: input.cwd } : {}),
    })
  ).map((root) => ({
    ...root,
    origin: "claudePlugin" as const,
    kind: "plugin" as const,
    writable: false,
  }));
  return [...roots, ...pluginRoots];
}

/**
 * Every skill root on disk — provider homes, project ancestors and Claude plugins —
 * deduped by resolved path. Both the inventory and the manager read roots here so
 * the writability rule below can never be written twice.
 */
export async function collectSkillRoots(input: SkillsCatalogDiscoveryInput): Promise<SkillRoot[]> {
  const roots = await catalogRootsWithPlugins({ ...input, includeDuplicateOrigins: true });
  const seen = new Set<string>();
  const collected: SkillRoot[] = [];
  for (const root of roots) {
    const resolvedPath = nodePath.resolve(root.path);
    if (seen.has(resolvedPath)) continue;
    seen.add(resolvedPath);
    collected.push({ ...root, path: resolvedPath });
  }
  return collected;
}

/**
 * Only Synara-owned roots take writes. Ancestor project roots are readable context,
 * so a project root is writable only when it is the open project's own `.synara/skills`.
 */
export function skillRootWritable(
  root: Pick<SkillRoot, "scope" | "origin" | "path" | "writable">,
  cwd: string | null | undefined,
): boolean {
  if (root.scope !== "project") return root.writable === true;
  return (
    root.origin === "synara" &&
    cwd !== undefined &&
    cwd !== null &&
    nodePath.resolve(root.path) === nodePath.resolve(cwd, ".synara", "skills")
  );
}

export function skillsCatalogRoots(input: SkillsCatalogRootInput): SkillRoot[] {
  return rootsForOrderedOrigins(
    input,
    orderedOriginsForProvider(input.provider, input.includeSynaraRoot !== false),
  );
}

export function providerNativeSkillRoots(input: SkillsCatalogRootInput): SkillRoot[] {
  return rootsForOrderedOrigins(input, orderedOriginsForProvider(input.provider, false, false));
}

export async function discoverSkillsCatalog(
  input: SkillsCatalogDiscoveryInput,
): Promise<ProviderSkillDescriptor[]> {
  const cacheKey = [
    input.cwd?.trim() ?? "",
    input.projectCwd ?? "",
    input.provider ?? "",
    input.homeDir,
    input.claudeConfigDir ?? "",
    input.synaraBaseDir,
    input.codexHomePath?.trim() ?? "",
    input.piAgentDir?.trim() ?? "",
    input.ompAgentDir?.trim() ?? "",
    input.includeDuplicateOrigins ? "all-origins" : "deduped",
  ].join("\u0000");

  if (!input.forceReload) {
    const entry = skillsCatalogCache.get(cacheKey);
    if (entry && Date.now() - entry.at <= SKILLS_CATALOG_CACHE_TTL_MS) {
      return [...entry.skills];
    }
  }

  const inflight = skillsCatalogInflight.get(cacheKey);
  if (inflight) {
    return [...(await inflight)];
  }

  const scanGeneration = skillsCatalogGeneration;
  const scan = (async () => {
    await ensureSynaraSkillsDir(input.synaraBaseDir);
    const roots = await catalogRootsWithPlugins(input);
    const skills = input.includeDuplicateOrigins
      ? await collectSkillDescriptorsFromRoots(roots)
      : await collectSkillsFromRoots(roots);

    if (scanGeneration !== skillsCatalogGeneration) {
      return skills;
    }
    skillsCatalogCache.delete(cacheKey);
    skillsCatalogCache.set(cacheKey, { at: Date.now(), skills });
    while (skillsCatalogCache.size > SKILLS_CATALOG_CACHE_MAX_ENTRIES) {
      const oldestKey = skillsCatalogCache.keys().next().value;
      if (oldestKey === undefined) {
        break;
      }
      skillsCatalogCache.delete(oldestKey);
    }
    return skills;
  })();

  skillsCatalogInflight.set(cacheKey, scan);
  try {
    return [...(await scan)];
  } finally {
    if (skillsCatalogInflight.get(cacheKey) === scan) skillsCatalogInflight.delete(cacheKey);
  }
}

// Provider-native discovery results win on name conflicts; catalog entries fill the gaps.
export function mergeSkillsIntoCatalog(input: {
  readonly native: ReadonlyArray<ProviderSkillDescriptor>;
  readonly catalog: ReadonlyArray<ProviderSkillDescriptor>;
}): ProviderSkillDescriptor[] {
  const byName = new Map<string, ProviderSkillDescriptor>();
  for (const skill of [...input.native, ...input.catalog]) {
    const key = skillNameKey(skill.name);
    const survivor = byName.get(key);
    if (!survivor) {
      byName.set(key, skill);
      continue;
    }
    // Same rule as collectSkillsFromRoots: a dropped copy of another scope still
    // counts as a copy of that name existing.
    if (
      survivor.scope === "project" &&
      survivor.hasGlobalCopy !== true &&
      (skill.scope !== "project" || skill.hasGlobalCopy === true)
    ) {
      byName.set(key, { ...survivor, hasGlobalCopy: true });
    }
  }
  return [...byName.values()];
}

/**
 * The one rule that decides whether a discovered skill is offered: a copy is hidden
 * by its own scope's list, and a global name only reaches project copies while a
 * global copy of that name still exists. `skillsInventory.groupCopies` applies the
 * same rule to on-disk copies, and `isSkillHiddenForPick` is the same rule for an
 * explicit pick, so Settings, the menu, and invocation cannot disagree.
 *
 * `skills` holds one entry per name, so a project copy can stand for a name that
 * also has a global copy the dedupe dropped; `hasGlobalCopy` is what keeps that
 * copy from reading as a project-only skill whose global hide went stale.
 */
export function filterHiddenSkills(
  skills: ReadonlyArray<ProviderSkillDescriptor>,
  input: { settings: SkillsServerSettings; cwd: string | null | undefined },
): ProviderSkillDescriptor[] {
  const { global: globalNames, project: projectNames } = disabledSkillNameSets({
    global: input.settings.disabled,
    project: input.cwd ? (input.settings.projectDisabled[input.cwd] ?? []) : [],
  });
  if (globalNames.size === 0 && projectNames.size === 0) return [...skills];
  const namesWithGlobalCopy = new Set(
    skills.filter((skill) => skillHasGlobalCopy(skill)).map((skill) => skillNameKey(skill.name)),
  );
  return skills.filter((skill) => {
    const key = skillNameKey(skill.name);
    return !projectNames.has(key) && !(globalNames.has(key) && namesWithGlobalCopy.has(key));
  });
}
