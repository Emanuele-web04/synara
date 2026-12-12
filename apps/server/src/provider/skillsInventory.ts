// FILE: skillsInventory.ts
// Purpose: Build the truthful cross-provider skill inventory shown in Settings.
//          Unlike the composer catalog, this keeps every origin, reports broken
//          folders, and marks the active and shadowed copies for a chosen provider.
// Layer: Server provider discovery helper

import type { Dirent } from "node:fs";
import * as fs from "node:fs/promises";
import { createHash } from "node:crypto";
import * as nodePath from "node:path";

import type {
  ProviderKind,
  SkillCopy,
  SkillDisabledNames,
  SkillEntry,
  SkillInventoryResult,
  SkillIssue,
  SkillLinkState,
  SkillRootOrigin,
  SkillRootStatus,
} from "@synara/contracts";
import { SKILL_FILE_MAX_BYTES, SKILL_INLINE_MAX_BYTES } from "@synara/contracts";

import { discoverClaudePluginSkillRoots } from "./claudePluginSkills.ts";
import {
  collectSkillMarkdownPaths,
  parseSkillFrontmatter,
  skillInvocationName,
  skillNameKey,
  skillsCatalogRoots,
  type SkillRoot,
} from "./skillsCatalog.ts";

export interface SkillsInventoryInput {
  readonly cwd?: string | null;
  readonly homeDir: string;
  readonly synaraBaseDir: string;
  readonly claudeConfigDir?: string | undefined;
  readonly codexHomePath?: string | null;
  readonly piAgentDir?: string | null;
  readonly ompAgentDir?: string | null;
  readonly provider?: ProviderKind | null;
  readonly providerInstanceId?: string | undefined;
  readonly disabled?: SkillDisabledNames | undefined;
}

interface InventoryRoot {
  readonly id: string;
  readonly path: string;
  readonly scope: "global" | "project";
  readonly origin: SkillRootOrigin;
  readonly kind: "home" | "project" | "plugin";
  readonly writable: boolean;
  readonly includeMarkdownFiles: boolean;
  readonly followSymlinks: boolean;
  readonly namespace?: string;
}

const SKIP_NAMES = new Set([".git", ".hg", ".svn", ".trash", "node_modules", "__MACOSX"]);
const MAX_DESCRIPTION = 4_096;

function rootId(root: Pick<InventoryRoot, "scope" | "origin" | "path">): string {
  return `${root.scope}:${root.origin}:${root.path}`;
}

function providerForOrigin(origin: SkillRootOrigin): ProviderKind | undefined {
  switch (origin) {
    case "codex":
      return "codex";
    case "claude":
    case "claudePlugin":
      return "claudeAgent";
    case "cursor":
      return "cursor";
    case "grok":
      return "grok";
    case "factory":
      return "droid";
    case "opencode":
      return "opencode";
    case "pi":
      return "pi";
    case "devin":
      return "devin";
    case "omp":
      return "omp";
    default:
      return undefined;
  }
}

function isContained(parent: string, child: string): boolean {
  const relative = nodePath.relative(parent, child);
  return (
    relative === "" ||
    (!relative.startsWith(`..${nodePath.sep}`) &&
      relative !== ".." &&
      !nodePath.isAbsolute(relative))
  );
}

function issue(input: {
  code: SkillIssue["code"];
  severity: SkillIssue["severity"];
  message: string;
  path?: string;
  rootId?: string;
  skillName?: string;
}): SkillIssue {
  return {
    code: input.code,
    severity: input.severity,
    message: input.message,
    ...(input.path ? { path: input.path } : {}),
    ...(input.rootId ? { rootId: input.rootId } : {}),
    ...(input.skillName ? { skillName: input.skillName } : {}),
  };
}

async function buildRoots(input: SkillsInventoryInput): Promise<InventoryRoot[]> {
  const roots = skillsCatalogRoots({
    cwd: input.cwd ?? null,
    homeDir: input.homeDir,
    synaraBaseDir: input.synaraBaseDir,
    ...(input.provider ? { provider: input.provider } : {}),
    ...(input.claudeConfigDir ? { claudeConfigDir: input.claudeConfigDir } : {}),
    ...(input.codexHomePath ? { codexHomePath: input.codexHomePath } : {}),
    ...(input.piAgentDir ? { piAgentDir: input.piAgentDir } : {}),
    ...(input.ompAgentDir ? { ompAgentDir: input.ompAgentDir } : {}),
    includeDuplicateOrigins: true,
  });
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
  const allRoots: SkillRoot[] = [...roots, ...pluginRoots];
  const seen = new Set<string>();
  const inventory: InventoryRoot[] = [];
  for (const root of allRoots) {
    const resolvedPath = nodePath.resolve(root.path);
    if (seen.has(resolvedPath)) continue;
    seen.add(resolvedPath);
    const origin = (root.origin ?? root.scope ?? "project") as SkillRootOrigin;
    const scope = root.scope === "project" ? "project" : "global";
    // Ancestor project roots are readable context, not write targets. Only the
    // open project's own `.synara/skills` maps to the manager's project target.
    const writable =
      scope === "global"
        ? root.writable === true
        : origin === "synara" &&
          input.cwd !== undefined &&
          input.cwd !== null &&
          resolvedPath === nodePath.resolve(input.cwd, ".synara", "skills");
    inventory.push({
      id: rootId({ scope, origin, path: resolvedPath }),
      path: resolvedPath,
      scope,
      origin,
      kind: root.kind ?? (root.scope === "project" ? "project" : "home"),
      writable,
      includeMarkdownFiles: root.includeMarkdownFiles === true,
      followSymlinks: root.followSymlinks !== false,
      ...(root.namespace ? { namespace: root.namespace } : {}),
    });
  }
  return inventory;
}

async function skillVersion(contents: string): Promise<string> {
  return `sha256:${createHash("sha256").update(contents).digest("hex")}`;
}

/** Read at most the manager's file limit so one huge SKILL.md cannot exhaust memory. */
async function readSkillTextBounded(path: string, maxBytes: number): Promise<string | null> {
  const handle = await fs.open(path, "r").catch(() => null);
  if (handle === null) return null;
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) return null;
    const length = Math.min(stat.size, maxBytes + 1);
    const buffer = Buffer.alloc(length);
    let offset = 0;
    while (offset < length) {
      const { bytesRead } = await handle.read(buffer, offset, length - offset, offset);
      if (bytesRead === 0) break;
      offset += bytesRead;
    }
    return buffer.subarray(0, offset).toString("utf8");
  } finally {
    await handle.close().catch(() => undefined);
  }
}

function frontmatterString(
  values: Record<string, string | boolean>,
  keys: readonly string[],
): string | undefined {
  for (const key of keys) {
    const value = values[key];
    if (typeof value === "string" && value.trim().length > 0) return value.trim();
  }
  return undefined;
}

async function readCopy(input: {
  root: InventoryRoot;
  skillPath: string;
  disabled: DisabledNameSets;
  providerInstanceId?: string | undefined;
}): Promise<{ copy: SkillCopy; issues: SkillIssue[] } | null> {
  const stat = await fs.stat(input.skillPath).catch(() => null);
  if (stat === null || !stat.isFile()) return null;
  const contents = await readSkillTextBounded(input.skillPath, SKILL_FILE_MAX_BYTES);
  if (contents === null) return null;
  const directory = nodePath.dirname(input.skillPath);
  const frontmatter = parseSkillFrontmatter(contents);
  const name = skillInvocationName(input.skillPath, frontmatter, input.root.namespace).slice(
    0,
    128,
  );
  const description = frontmatterString(frontmatter, ["description"])?.slice(0, MAX_DESCRIPTION);
  const displayName = frontmatterString(frontmatter, [
    "display-name",
    "displayName",
    "title",
  ])?.slice(0, 256);
  const shortDescription = frontmatterString(frontmatter, [
    "short-description",
    "shortDescription",
    "summary",
  ])?.slice(0, 512);
  const issues: SkillIssue[] = [];
  if (Object.keys(frontmatter).length === 0) {
    issues.push(
      issue({
        code: "missing-frontmatter",
        severity: "warning",
        message: "SKILL.md has no frontmatter. Add name and description so agents can pick it.",
        path: input.skillPath,
        rootId: input.root.id,
        skillName: name,
      }),
    );
  } else {
    if (!frontmatterString(frontmatter, ["name"])) {
      issues.push(
        issue({
          code: "missing-name",
          severity: "warning",
          message: "No name in frontmatter. Using the file or folder name.",
          path: input.skillPath,
          rootId: input.root.id,
          skillName: name,
        }),
      );
    }
    if (!description) {
      issues.push(
        issue({
          code: "missing-description",
          severity: "warning",
          message: "SKILL.md has no description. Agents use it to decide when to load the skill.",
          path: input.skillPath,
          rootId: input.root.id,
          skillName: name,
        }),
      );
    }
  }
  if (stat.size > SKILL_INLINE_MAX_BYTES) {
    issues.push(
      issue({
        code: "oversized-skill",
        severity: "warning",
        message: `SKILL.md is ${Math.ceil(stat.size / 1024)} KB. Providers that inline it cap content at 24 KB.`,
        path: input.skillPath,
        rootId: input.root.id,
        skillName: name,
      }),
    );
  }

  let link: SkillLinkState = "real";
  let realPath: string | undefined;
  try {
    const [directoryStat, fileStat, resolvedPath] = await Promise.all([
      fs.lstat(directory),
      fs.lstat(input.skillPath),
      fs.realpath(input.skillPath),
    ]);
    realPath = resolvedPath;
    if (directoryStat.isSymbolicLink() || fileStat.isSymbolicLink()) {
      link = "symlink";
    }
  } catch {
    link = "broken";
  }

  const key = skillNameKey(name);
  const provider = providerForOrigin(input.root.origin);
  const copy: SkillCopy = {
    id: `${input.root.id}:${nodePath.relative(input.root.path, input.skillPath)}`,
    rootId: input.root.id,
    name,
    ...(displayName ? { displayName } : {}),
    ...(description ? { description } : {}),
    ...(shortDescription ? { shortDescription } : {}),
    path: input.skillPath,
    directory,
    ...(realPath ? { realPath } : {}),
    link,
    scope: input.root.scope,
    origin: input.root.origin,
    ...(provider ? { provider } : {}),
    ...(input.providerInstanceId ? { providerInstanceId: input.providerInstanceId } : {}),
    enabled:
      frontmatter["disable-model-invocation"] !== true &&
      frontmatter["disableModelInvocation"] !== true,
    // A copy is hidden by its own scope's toggle. A global hide also covers project
    // copies, because a skill disabled everywhere must not reappear in a project;
    // groupCopies relaxes that when the global name is stale (no global copy left).
    visible:
      !input.disabled.global.has(key) &&
      !(input.root.scope === "project" && input.disabled.project.has(key)),
    writable: input.root.writable,
    active: false,
    version: await skillVersion(contents),
    sizeBytes: stat.size,
    modifiedAt: stat.mtime.toISOString(),
    issues,
  };
  return { copy, issues };
}

async function scanRoot(input: {
  root: InventoryRoot;
  disabled: DisabledNameSets;
  providerInstanceId?: string | undefined;
}): Promise<{
  status: SkillRootStatus;
  copies: SkillCopy[];
  diagnostics: SkillIssue[];
}> {
  const rootIssues: SkillIssue[] = [];
  const diagnostics: SkillIssue[] = [];
  let state: SkillRootStatus["state"] = "present";
  try {
    const stat = await fs.lstat(input.root.path);
    if (stat.isSymbolicLink()) {
      const target = await fs.stat(input.root.path);
      if (!target.isDirectory()) state = "not-directory";
    } else if (!stat.isDirectory()) {
      state = "not-directory";
    }
  } catch {
    state = "missing";
  }
  if (state === "missing") {
    if (input.root.writable) {
      const diagnostic = issue({
        code: "root-missing",
        severity: "info",
        message: "This skill folder does not exist yet.",
        path: input.root.path,
        rootId: input.root.id,
      });
      rootIssues.push(diagnostic);
      diagnostics.push(diagnostic);
    }
    return {
      status: {
        id: input.root.id,
        origin: input.root.origin,
        scope: input.root.scope,
        path: input.root.path,
        state,
        writable: input.root.writable,
        skillCount: 0,
        issues: rootIssues,
      },
      copies: [],
      diagnostics,
    };
  }
  if (state === "not-directory") {
    const diagnostic = issue({
      code: "root-not-directory",
      severity: "warning",
      message: "This skill path is not a directory.",
      path: input.root.path,
      rootId: input.root.id,
    });
    rootIssues.push(diagnostic);
    diagnostics.push(diagnostic);
    return {
      status: {
        id: input.root.id,
        origin: input.root.origin,
        scope: input.root.scope,
        path: input.root.path,
        state,
        writable: input.root.writable,
        skillCount: 0,
        issues: rootIssues,
      },
      copies: [],
      diagnostics,
    };
  }

  let skillPaths: string[];
  let entries: Dirent[];
  try {
    [skillPaths, entries] = await Promise.all([
      collectSkillMarkdownPaths(input.root.path, {
        ...(input.root.includeMarkdownFiles ? { includeMarkdownFiles: true } : {}),
        ...(input.root.followSymlinks ? {} : { followSymlinks: false }),
      }),
      fs.readdir(input.root.path, { withFileTypes: true }),
    ]);
  } catch {
    const diagnostic = issue({
      code: "root-unreadable",
      severity: "error",
      message: "Synara could not read this skill folder.",
      path: input.root.path,
      rootId: input.root.id,
    });
    rootIssues.push(diagnostic);
    diagnostics.push(diagnostic);
    return {
      status: {
        id: input.root.id,
        origin: input.root.origin,
        scope: input.root.scope,
        path: input.root.path,
        state: "unreadable",
        writable: input.root.writable,
        skillCount: 0,
        issues: rootIssues,
      },
      copies: [],
      diagnostics,
    };
  }

  const knownDirs = new Set<string>();
  for (const skillPath of skillPaths) {
    let current = nodePath.dirname(skillPath);
    while (isContained(input.root.path, current)) {
      knownDirs.add(current);
      const parent = nodePath.dirname(current);
      if (parent === current) break;
      current = parent;
    }
  }

  const copies: SkillCopy[] = [];
  for (const skillPath of skillPaths) {
    const result = await readCopy({
      root: input.root,
      skillPath,
      disabled: input.disabled,
      ...(input.providerInstanceId ? { providerInstanceId: input.providerInstanceId } : {}),
    });
    if (!result) continue;
    copies.push(result.copy);
    diagnostics.push(...result.issues);
  }

  for (const entry of entries) {
    if (SKIP_NAMES.has(entry.name)) continue;
    const entryPath = nodePath.join(input.root.path, entry.name);
    if (knownDirs.has(entryPath)) continue;
    if (entry.isSymbolicLink()) {
      try {
        const target = await fs.stat(entryPath);
        if (!target.isDirectory()) continue;
      } catch {
        const diagnostic = issue({
          code: "broken-symlink",
          severity: "warning",
          message: "This skill folder is a broken symlink.",
          path: entryPath,
          rootId: input.root.id,
        });
        rootIssues.push(diagnostic);
        diagnostics.push(diagnostic);
        continue;
      }
    } else if (!entry.isDirectory()) {
      continue;
    }
    let childEntries: string[] = [];
    try {
      childEntries = await fs.readdir(entryPath);
    } catch {
      // The root walk already reports unreadable roots; a single unreadable
      // child is still worth surfacing because it may be a skill the user expects.
      const diagnostic = issue({
        code: "root-unreadable",
        severity: "warning",
        message: "Synara could not read this skill folder.",
        path: entryPath,
        rootId: input.root.id,
      });
      rootIssues.push(diagnostic);
      diagnostics.push(diagnostic);
      continue;
    }
    const diagnostic = issue({
      code: childEntries.length === 0 ? "unrecognized-folder" : "missing-skill-md",
      severity: "warning",
      message:
        childEntries.length === 0
          ? "This folder is empty. Remove it or add a SKILL.md."
          : "This folder has no SKILL.md, so Synara does not load it as a skill.",
      path: entryPath,
      rootId: input.root.id,
    });
    rootIssues.push(diagnostic);
    diagnostics.push(diagnostic);
  }

  return {
    status: {
      id: input.root.id,
      origin: input.root.origin,
      scope: input.root.scope,
      path: input.root.path,
      state,
      writable: input.root.writable,
      skillCount: copies.length,
      issues: rootIssues,
    },
    copies,
    diagnostics,
  };
}

interface DisabledNameSets {
  readonly global: ReadonlySet<string>;
  readonly project: ReadonlySet<string>;
}

function groupCopies(
  allCopies: ReadonlyArray<SkillCopy>,
  disabled: DisabledNameSets,
): SkillEntry[] {
  const byName = new Map<string, SkillCopy[]>();
  for (const copy of allCopies) {
    const key = skillNameKey(copy.name);
    byName.set(key, [...(byName.get(key) ?? []), copy]);
  }
  const entries: SkillEntry[] = [];
  for (const [key, copies] of byName.entries()) {
    // A global name with no global copy left is stale: it must not keep hiding the
    // project copies the settings list is about.
    const hasGlobalCopy = copies.some((copy) => copy.scope !== "project");
    const hiddenByStaleGlobal = !hasGlobalCopy && disabled.global.has(key);
    const scopedCopies = hiddenByStaleGlobal
      ? copies.map((copy) => ({
          ...copy,
          visible: !disabled.project.has(key),
        }))
      : copies;
    // Promise.all preserves the catalog's root order and the scanner's path order.
    const active = scopedCopies.find((copy) => copy.visible) ?? scopedCopies[0];
    if (!active) continue;
    const withActive = scopedCopies.map((copy) => ({
      ...copy,
      active: copy.id === active.id,
      ...(copy.id !== active.id ? { shadowedBy: active.path } : {}),
    }));
    const primary = withActive.find((copy) => copy.active) ?? withActive[0]!;
    const issues = withActive.flatMap((copy) => copy.issues);
    entries.push({
      key,
      name: primary.name,
      ...(primary.displayName ? { displayName: primary.displayName } : {}),
      ...(primary.description ? { description: primary.description } : {}),
      disabled: !active.visible,
      activeCopyId: active.id,
      copies: withActive,
      issues,
    });
  }
  return entries.toSorted((left, right) => left.name.localeCompare(right.name));
}

export async function buildSkillsInventory(
  input: SkillsInventoryInput,
): Promise<SkillInventoryResult> {
  const configured = input.disabled ?? { global: [], project: [] };
  const disabled: DisabledNameSets = {
    global: new Set(configured.global.map((name) => skillNameKey(name))),
    project: new Set(configured.project.map((name) => skillNameKey(name))),
  };
  const roots = await buildRoots(input);
  const rootResults = await Promise.all(
    roots.map((root) =>
      scanRoot({
        root,
        disabled,
        ...(input.providerInstanceId ? { providerInstanceId: input.providerInstanceId } : {}),
      }),
    ),
  );
  const copies = rootResults.flatMap((result) => result.copies);
  const entries = groupCopies(copies, disabled);
  const knownNames = new Set(entries.map((entry) => entry.key));
  const diagnostics = rootResults.flatMap((result) => result.diagnostics);
  const staleNames = new Map<string, string>();
  for (const name of [...configured.global, ...configured.project]) {
    const key = skillNameKey(name);
    if (knownNames.has(key)) continue;
    staleNames.set(key, name);
  }
  for (const name of staleNames.values()) {
    diagnostics.push(
      issue({
        code: "stale-disabled",
        severity: "info",
        message: "This skill is hidden but no longer exists on disk.",
        skillName: name,
      }),
    );
  }
  return {
    entries,
    roots: rootResults.map((result) => result.status),
    diagnostics,
    disabled: configured,
    synaraSkillsDir: nodePath.join(input.synaraBaseDir, "skills"),
    ...(input.cwd ? { projectCwd: input.cwd } : {}),
    generatedAt: new Date().toISOString(),
  };
}
