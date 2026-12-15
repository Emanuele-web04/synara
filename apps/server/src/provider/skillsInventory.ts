// FILE: skillsInventory.ts
// Purpose: Build the truthful cross-provider skill inventory shown in Settings.
//          Unlike the composer catalog, this keeps every origin, reports broken
//          folders, and marks the active and shadowed copies for a chosen provider.
// Layer: Server provider discovery helper

import { disabledSkillNameSets, SKILL_ORIGIN_PROVIDERS } from "@synara/shared/skills";
import {
  providerStartOptionsFromInstance,
  resolveProviderInstance,
} from "@synara/shared/providerInstances";
import { expandHomePath } from "@synara/shared/synaraHome";
import { providerStartOptionsFromServerSettings } from "@synara/shared/serverSettings";
import type { Dirent } from "node:fs";
import * as fs from "node:fs/promises";
import { createHash } from "node:crypto";
import * as nodePath from "node:path";

import type {
  ProviderSkillDescriptor,
  ServerSettings,
  SkillInventoryInput,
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

import {
  type SkillsCatalogDiscoveryInput,
  collectSkillMarkdownPaths,
  collectSkillRoots,
  parseSkillFrontmatter,
  readDiscoveryFile,
  skipSkillDirectory,
  skillInvocationName,
  skillNameKey,
  skillRootWritable,
} from "./skillsCatalog.ts";
import { requireRealRoot } from "./skillsManager.ts";
import { isContainedPath } from "../workspace/realPathContainment.ts";

// Inventory and detail reads must agree on which instance owns each provider root.
export function skillEnvironment(
  settings: ServerSettings,
  input: SkillInventoryInput,
  homeDir: string,
) {
  const instance =
    input.instanceId || input.provider ? resolveProviderInstance(settings, input) : null;
  if (input.instanceId && !instance) return null;
  const options = {
    ...providerStartOptionsFromServerSettings(settings),
    ...(instance ? providerStartOptionsFromInstance(instance) : {}),
  };
  const expand = (path?: string) => (path?.trim() ? expandHomePath(path.trim(), homeDir) : null);
  const claude = options.claudeAgent;
  const claudeHome = expand(claude?.homePath);
  return {
    instanceId: instance?.instanceId,
    overrides: {
      claudeConfigDir:
        expand(claude?.environment?.CLAUDE_CONFIG_DIR) ??
        (claudeHome ? nodePath.join(claudeHome, ".claude") : undefined),
      codexHomePath: expand(options.codex?.homePath),
      piAgentDir: expand(options.pi?.agentDir),
      ompAgentDir: expand(options.omp?.agentDir),
    },
  };
}

export interface SkillsInventoryInput extends SkillsCatalogDiscoveryInput {
  readonly catalog?: readonly ProviderSkillDescriptor[];
  readonly providerInstanceId?: string | undefined;
  readonly disabled?: SkillDisabledNames | undefined;
}

interface InventoryRoot {
  readonly id: string;
  readonly path: string;
  readonly scope: "global" | "project";
  readonly origin: SkillRootOrigin;
  readonly writable: boolean;
  readonly includeMarkdownFiles: boolean;
  readonly followSymlinks: boolean;
  readonly namespace?: string;
}

const MAX_DESCRIPTION = 4_096;

function rootId(root: Pick<InventoryRoot, "scope" | "origin" | "path">): string {
  return `${root.scope}:${root.origin}:${root.path}`;
}

async function buildRoots(input: SkillsInventoryInput): Promise<InventoryRoot[]> {
  const allRoots = await collectSkillRoots(input);
  return allRoots.map((root) => {
    const origin = (root.origin ?? root.scope ?? "project") as SkillRootOrigin;
    const scope = root.scope === "project" ? "project" : "global";
    return {
      id: rootId({ scope, origin, path: root.path }),
      path: root.path,
      scope,
      origin,
      writable: skillRootWritable(root, input.cwd),
      includeMarkdownFiles: root.includeMarkdownFiles === true,
      followSymlinks: root.followSymlinks !== false,
      ...(root.namespace ? { namespace: root.namespace } : {}),
    };
  });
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
  realRoot: string | null;
  root: InventoryRoot;
  skillPath: string;
  providerInstanceId?: string | undefined;
}): Promise<SkillCopy | null> {
  const file = await readDiscoveryFile(input.skillPath);
  if (!file) return null;
  const { bytes, stat } = file;
  const directory = nodePath.dirname(input.skillPath);
  const frontmatter = parseSkillFrontmatter(bytes.toString("utf8"));
  const name = skillInvocationName(input.skillPath, frontmatter, input.root.namespace);
  if (!name) return null;
  const description = frontmatterString(frontmatter, ["description"])?.slice(0, MAX_DESCRIPTION);
  const displayName = frontmatterString(frontmatter, ["display-name", "displayName", "title"])
    ?.slice(0, 256)
    .trimEnd();
  const shortDescription = frontmatterString(frontmatter, [
    "short-description",
    "shortDescription",
    "summary",
  ])
    ?.slice(0, 512)
    .trimEnd();
  const issues: SkillIssue[] = [];
  const warn = (code: SkillIssue["code"], message: string) => {
    issues.push({
      code,
      message,
      severity: "warning",
      path: input.skillPath,
      rootId: input.root.id,
      skillName: name,
    });
  };
  if (Object.keys(frontmatter).length === 0) {
    warn(
      "missing-frontmatter",
      "SKILL.md has no frontmatter. Add name and description so agents can pick it.",
    );
  } else {
    if (!frontmatterString(frontmatter, ["name"])) {
      warn("missing-name", "No name in frontmatter. Using the file or folder name.");
    }
    if (!description) {
      warn(
        "missing-description",
        "SKILL.md has no description. Agents use it to decide when to load the skill.",
      );
    }
  }
  if (stat.size > SKILL_INLINE_MAX_BYTES) {
    warn(
      "oversized-skill",
      `SKILL.md is ${Math.ceil(stat.size / 1024)} KB. Providers that inline it cap content at 24 KB.`,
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

  const provider = SKILL_ORIGIN_PROVIDERS[input.root.origin];
  return {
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
    readable: Boolean(
      input.realRoot &&
      realPath &&
      isContainedPath(input.realRoot, realPath) &&
      realPath.toLowerCase().endsWith(".md"),
    ),
    scope: input.root.scope,
    origin: input.root.origin,
    ...(provider ? { provider } : {}),
    ...(input.providerInstanceId ? { providerInstanceId: input.providerInstanceId } : {}),
    enabled:
      frontmatter["disable-model-invocation"] !== true &&
      frontmatter["disableModelInvocation"] !== true,
    visible: true,
    writable: input.root.writable && directory !== input.root.path,
    active: false,
    version: `sha256:${createHash("sha256").update(bytes).digest("hex")}`,
    sizeBytes: stat.size,
    modifiedAt: stat.mtime.toISOString(),
    issues,
  };
}

async function scanRoot(input: {
  root: InventoryRoot;
  providerInstanceId?: string | undefined;
}): Promise<{
  status: SkillRootStatus;
  copies: SkillCopy[];
  diagnostics: SkillIssue[];
}> {
  const { id, origin, scope, path, writable } = input.root;
  const rootIssues: SkillIssue[] = [];
  const diagnostics: SkillIssue[] = [];
  const copies: SkillCopy[] = [];
  function resultFor(state: SkillRootStatus["state"]) {
    return {
      status: {
        id,
        origin,
        scope,
        path,
        writable,
        state,
        skillCount: copies.length,
        issues: rootIssues,
      },
      copies,
      diagnostics: [...diagnostics, ...rootIssues],
    };
  }
  function report(
    code: SkillIssue["code"],
    message: string,
    location = path,
    severity: SkillIssue["severity"] = "warning",
  ) {
    rootIssues.push({ code, severity, message, path: location, rootId: id });
  }

  let skillPaths: string[];
  let entries: Dirent[];
  try {
    [skillPaths, entries] = await Promise.all([
      collectSkillMarkdownPaths(path, input.root),
      fs.readdir(path, { withFileTypes: true }),
    ]);
  } catch (cause) {
    const code = (cause as NodeJS.ErrnoException).code;
    if (code === "ENOENT") {
      if (writable) report("root-missing", "This skill folder does not exist yet.", path, "info");
      return resultFor("missing");
    }
    if (code === "ENOTDIR") {
      report("root-not-directory", "This skill path is not a directory.");
      return resultFor("not-directory");
    }
    report("root-unreadable", "Synara could not read this skill folder.", path, "error");
    return resultFor("unreadable");
  }

  // Only immediate children are checked for empty or unrecognized folders.
  const owner =
    input.root.scope === "project" ? nodePath.dirname(nodePath.dirname(path)) : undefined;
  const realRoot = await requireRealRoot(path, owner).catch(() => null);
  const knownDirs = new Set(
    skillPaths.map((file) => nodePath.relative(path, file).split(nodePath.sep)[0]),
  );
  for (const skillPath of skillPaths) {
    const result = await readCopy({ ...input, skillPath, realRoot });
    if (!result) {
      const stat = await fs.stat(skillPath).catch(() => null);
      const oversized = stat && stat.size > SKILL_FILE_MAX_BYTES;
      diagnostics.push({
        code: oversized ? "oversized-skill" : "root-unreadable",
        severity: "warning",
        message: oversized
          ? "Skill file exceeds the size limit."
          : "Could not read a valid skill from this file.",
        path: skillPath,
        rootId: input.root.id,
      });
      continue;
    }
    copies.push(result);
    diagnostics.push(...result.issues);
  }

  for (const entry of entries) {
    if (skipSkillDirectory(entry.name)) continue;
    const entryPath = nodePath.join(input.root.path, entry.name);
    if (knownDirs.has(entry.name)) continue;
    if (entry.isSymbolicLink()) {
      try {
        const target = await fs.stat(entryPath);
        if (!target.isDirectory()) continue;
      } catch {
        report("broken-symlink", "This skill folder is a broken symlink.", entryPath);
        continue;
      }
    } else if (!entry.isDirectory()) {
      continue;
    }
    let childEntries: string[] = [];
    try {
      childEntries = await fs.readdir(entryPath);
    } catch {
      report("root-unreadable", "Synara could not read this skill folder.", entryPath);
      continue;
    }
    if (childEntries.length === 0) {
      report(
        "unrecognized-folder",
        "This folder is empty. Remove it or add a SKILL.md.",
        entryPath,
      );
    } else {
      report(
        "missing-skill-md",
        "This folder has no SKILL.md, so Synara does not load it as a skill.",
        entryPath,
      );
    }
  }
  return resultFor("present");
}

function groupCopies(
  allCopies: ReadonlyArray<SkillCopy>,
  disabled: ReturnType<typeof disabledSkillNameSets>,
  catalog: readonly ProviderSkillDescriptor[] = [],
): SkillEntry[] {
  const winners = new Map(catalog.map((skill) => [skillNameKey(skill.name), skill.path]));
  const byName = new Map<string, SkillCopy[]>();
  for (const copy of allCopies) {
    const key = skillNameKey(copy.name);
    const group = byName.get(key);
    if (group) group.push(copy);
    else byName.set(key, [copy]);
  }
  const entries: SkillEntry[] = [];
  for (const [key, copies] of byName.entries()) {
    const winner = winners.get(key);
    const primary =
      copies.find((copy) => copy.path === winner || (winner && copy.realPath === winner)) ??
      copies[0];
    if (!primary) continue;
    const hidden =
      disabled.project.has(key) ||
      (disabled.global.has(key) && copies.some((copy) => copy.scope === "global"));
    entries.push({
      key,
      name: primary.name,
      ...(primary.displayName ? { displayName: primary.displayName } : {}),
      ...(primary.description ? { description: primary.description } : {}),
      disabled: hidden,
      activeCopyId: primary.id,
      copies: copies.map((copy) => ({
        ...copy,
        visible: !hidden,
        active: copy === primary,
        ...(copy === primary ? {} : { shadowedBy: primary.path }),
      })),
      issues: copies.flatMap((copy) => copy.issues),
    });
  }
  return entries.toSorted((left, right) => left.name.localeCompare(right.name));
}

export async function buildSkillsInventory(
  input: SkillsInventoryInput,
): Promise<SkillInventoryResult> {
  const configured = input.disabled ?? { global: [], project: [] };
  const disabled = disabledSkillNameSets(configured);
  const roots = await buildRoots(input);
  const rootResults = await Promise.all(
    roots.map((root) => scanRoot({ root, providerInstanceId: input.providerInstanceId })),
  );
  const copies = rootResults.flatMap((result) => result.copies);
  const entries = groupCopies(copies, disabled, input.catalog);
  const knownNames = new Set(entries.map((entry) => entry.key));
  const diagnostics = rootResults.flatMap((result) => result.diagnostics);
  // One issue per scope, because the two settings lists are cleared separately and
  // the Settings list has to say which one holds the stale name.
  for (const scope of ["global", "project"] as const) {
    for (const name of new Set(configured[scope])) {
      if (!name.trim() || knownNames.has(skillNameKey(name))) continue;
      diagnostics.push({
        code: "stale-disabled",
        severity: "info",
        message:
          scope === "global"
            ? "This skill is disabled everywhere but no longer exists on disk."
            : "This skill is disabled in this project but no longer exists on disk.",
        skillName: name.trim(),
      });
    }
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
