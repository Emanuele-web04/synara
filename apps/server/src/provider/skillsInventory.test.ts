// FILE: skillsInventory.test.ts
// Purpose: Verifies the manager inventory: every origin, active/shadowed copies,
//          unrecognized folders, broken links, metadata warnings, and visibility.
// Layer: Server provider tests

import { mkdtempSync, rmSync } from "node:fs";
import { chmod, mkdir, realpath, symlink, writeFile } from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  clearSkillsCatalogCacheForTests,
  discoverSkillsCatalog,
  filterHiddenSkills,
  mergeSkillsIntoCatalog,
} from "./skillsCatalog.ts";
import { buildSkillsInventory, skillEnvironment } from "./skillsInventory.ts";
import { DEFAULT_SERVER_SETTINGS } from "@synara/contracts";
import { deleteSkill, readSkillAtPath } from "./skillsManager.ts";

let root: string;
let homeDir: string;
let synaraBaseDir: string;
let cwd: string;

async function writeSkill(
  skillDir: string,
  name: string,
  description: string,
  extra = "",
): Promise<void> {
  await mkdir(skillDir, { recursive: true });
  await writeFile(
    path.join(skillDir, "SKILL.md"),
    `---
name: ${name}
description: ${description}
${extra}---

# ${name}
`,
  );
}

beforeEach(() => {
  clearSkillsCatalogCacheForTests();
  root = mkdtempSync(path.join(os.tmpdir(), "synara-skills-inventory-"));
  homeDir = path.join(root, "home");
  synaraBaseDir = path.join(homeDir, ".synara");
  cwd = path.join(root, "repo");
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("buildSkillsInventory", () => {
  it("uses the selected instance's Codex home for inventory and detail reads", async () => {
    const homePath = path.join(root, "work-codex");
    const instanceId = "codex_work";
    const settings = {
      ...DEFAULT_SERVER_SETTINGS,
      providerInstances: {
        [instanceId]: { driver: "codex" as const, enabled: true, config: { homePath } },
      },
    };
    await writeSkill(path.join(homePath, "skills", "release"), "release", "Instance only");
    const environment = skillEnvironment(settings, { provider: "codex", instanceId }, homeDir)!;
    const result = await buildSkillsInventory({
      homeDir,
      synaraBaseDir,
      ...environment.overrides,
      providerInstanceId: environment.instanceId,
    });
    const copy = result.entries[0]!.copies[0]!;
    expect(copy.providerInstanceId).toBe(instanceId);
    const read = skillEnvironment(settings, { instanceId: copy.providerInstanceId! }, homeDir)!;
    const detail = await readSkillAtPath({
      baseDir: synaraBaseDir,
      homeDir,
      path: copy.path,
      ...read.overrides,
    });
    expect(detail.contents).toContain("Instance only");
    expect(skillEnvironment(settings, { instanceId: "unknown" }, homeDir)).toBeNull();
  });

  it("marks Cursor's native home winner over a portable project copy", async () => {
    const native = path.join(homeDir, ".cursor", "skills", "release");
    await writeSkill(native, "release", "Native");
    await writeSkill(path.join(cwd, ".synara", "skills", "release"), "release", "Portable");
    const input = { homeDir, synaraBaseDir, cwd, provider: "cursor" as const };
    const catalog = mergeSkillsIntoCatalog({
      native: [{ name: "release", path: path.join(native, "SKILL.md"), enabled: true }],
      catalog: await discoverSkillsCatalog(input),
    });
    const { entries } = await buildSkillsInventory({ ...input, catalog });
    expect(entries[0]?.copies).toHaveLength(2);
    expect(entries[0]?.copies.find((copy) => copy.active)?.path).toBe(catalog[0]?.path);
    expect(entries[0]?.description).toBe("Native");
  });

  it("counts a home folder reached through a project ancestor alias only once", async () => {
    const skills = path.join(synaraBaseDir, "skills");
    await writeSkill(path.join(skills, "release"), "release", "Home copy");
    await mkdir(path.join(skills, "incomplete"));
    const alias = path.join(root, "alias");
    await symlink(homeDir, alias, "junction");
    const input = {
      homeDir: await realpath(homeDir),
      synaraBaseDir: path.join(alias, ".synara"),
      cwd: await realpath(homeDir),
    };

    const inventory = await buildSkillsInventory(input);
    const release = inventory.entries.find((entry) => entry.name === "release");
    expect(release?.copies.map((copy) => copy.scope)).toEqual(["global"]);
    expect(
      inventory.diagnostics.filter((issue) => issue.code === "unrecognized-folder"),
    ).toHaveLength(1);
    const catalog = await discoverSkillsCatalog(input);
    expect(catalog.find((skill) => skill.name === "release")?.scope).toBe("synara");
  });

  it("groups copies, keeps every origin, and marks the provider-active copy", async () => {
    await writeSkill(path.join(synaraBaseDir, "skills", "shared"), "shared", "Synara copy");
    await writeSkill(path.join(homeDir, ".codex", "skills", "shared"), "shared", "Codex copy");

    const defaultView = await buildSkillsInventory({ homeDir, synaraBaseDir });
    const defaultEntry = defaultView.entries.find((entry) => entry.key === "shared");
    expect(defaultEntry?.copies.map((copy) => copy.origin)).toEqual(["synara", "codex"]);
    expect(defaultEntry?.copies.find((copy) => copy.active)?.origin).toBe("synara");
    expect(defaultEntry?.copies.filter((copy) => copy.active)).toHaveLength(1);

    const codexView = await buildSkillsInventory({
      homeDir,
      synaraBaseDir,
      provider: "codex",
    });
    const codexEntry = codexView.entries.find((entry) => entry.key === "shared");
    expect(codexEntry?.copies.find((copy) => copy.active)?.origin).toBe("codex");
  });

  it("reports broken links, empty folders, and folders without SKILL.md", async () => {
    await mkdir(path.join(homeDir, ".claude", "skills"), { recursive: true });
    await symlink(
      path.join(root, "missing-target"),
      path.join(homeDir, ".claude", "skills", "broken"),
    );
    await mkdir(path.join(homeDir, ".claude", "skills", "empty"), { recursive: true });
    const noSkill = path.join(homeDir, ".claude", "skills", "no-skill");
    await mkdir(noSkill, { recursive: true });
    await writeFile(path.join(noSkill, "README.md"), "notes\n");

    const inventory = await buildSkillsInventory({ homeDir, synaraBaseDir });
    const codes = inventory.diagnostics.map((diagnostic) => diagnostic.code);
    expect(codes).toContain("broken-symlink");
    expect(codes).toContain("unrecognized-folder");
    expect(codes).toContain("missing-skill-md");
    const claudeRoot = inventory.roots.find((item) =>
      item.path.endsWith(path.join(".claude", "skills")),
    );
    expect(claudeRoot?.skillCount).toBe(0);
    expect(claudeRoot?.issues.map((issue) => issue.code)).toContain("broken-symlink");
  });

  it("warns about missing frontmatter, name, description, and oversized content", async () => {
    const noFrontmatter = path.join(synaraBaseDir, "skills", "no-frontmatter");
    await mkdir(noFrontmatter, { recursive: true });
    await writeFile(path.join(noFrontmatter, "SKILL.md"), "# Just a body\n");
    await mkdir(path.join(synaraBaseDir, "skills", "no-description"), { recursive: true });
    await writeFile(
      path.join(synaraBaseDir, "skills", "no-description", "SKILL.md"),
      "---\nname: no-description\n---\n",
    );
    await mkdir(path.join(synaraBaseDir, "skills", "no-name"), { recursive: true });
    await writeFile(
      path.join(synaraBaseDir, "skills", "no-name", "SKILL.md"),
      "---\ndescription: Has no name\n---\n",
    );
    await mkdir(path.join(synaraBaseDir, "skills", "big"), { recursive: true });
    await writeFile(
      path.join(synaraBaseDir, "skills", "big", "SKILL.md"),
      `---\nname: big\ndescription: Big skill\n---\n\n${"x".repeat(25_000)}\n`,
    );

    const inventory = await buildSkillsInventory({ homeDir, synaraBaseDir });
    const codes = new Set(
      inventory.entries.flatMap((entry) => entry.issues.map((issue) => issue.code)),
    );
    expect(codes).toContain("missing-frontmatter");
    expect(codes).toContain("missing-description");
    expect(codes).toContain("missing-name");
    expect(codes).toContain("oversized-skill");
  });

  it("never scans the app-managed trash as a skill root", async () => {
    await writeSkill(path.join(synaraBaseDir, "skills", ".trash", "deleted"), "deleted", "Old");
    const inventory = await buildSkillsInventory({ homeDir, synaraBaseDir });
    expect(inventory.entries.find((entry) => entry.key === "deleted")).toBeUndefined();
  });

  it("includes project skills and applies global and project visibility", async () => {
    await writeSkill(path.join(synaraBaseDir, "skills", "shared"), "shared", "Global");
    await writeSkill(path.join(cwd, ".synara", "skills", "project-only"), "project-only", "Local");
    const inventory = await buildSkillsInventory({
      cwd,
      homeDir,
      synaraBaseDir,
      disabled: { global: ["shared", "gone"], project: ["project-only"] },
    });
    const shared = inventory.entries.find((entry) => entry.key === "shared");
    const projectOnly = inventory.entries.find((entry) => entry.key === "project-only");
    expect(shared?.copies[0]?.visible).toBe(false);
    expect(shared?.disabled).toBe(true);
    expect(projectOnly?.disabled).toBe(true);
    expect(inventory.diagnostics.map((issue) => issue.code)).toContain("stale-disabled");
  });

  it.each([
    { globalCopy: false, hide: "global", visible: true },
    { globalCopy: true, hide: "global", visible: false },
    { globalCopy: false, hide: "project", visible: false },
    { globalCopy: true, hide: "project", visible: false },
  ])(
    "agrees with invocation for a $hide hide with global copy = $globalCopy",
    async ({ globalCopy, hide, visible }) => {
      const name = "scoped";
      if (globalCopy) await writeSkill(path.join(synaraBaseDir, "skills", name), name, "Global");
      await writeSkill(path.join(cwd, ".synara", "skills", name), name, "Local");
      const input = { cwd, homeDir, synaraBaseDir };
      const global = hide === "global" ? [name] : [];
      const project = hide === "project" ? [name] : [];
      const inventory = await buildSkillsInventory({ ...input, disabled: { global, project } });
      const entry = inventory.entries.find((item) => item.key === name);
      expect(entry?.disabled).toBe(!visible);
      expect(entry?.copies).toHaveLength(globalCopy ? 2 : 1);
      expect(entry?.copies.every((copy) => copy.visible === visible)).toBe(true);

      const settings = { disabled: global, projectDisabled: { [cwd]: project } };
      for (const includeDuplicateOrigins of [true, false]) {
        const catalog = await discoverSkillsCatalog({ ...input, includeDuplicateOrigins });
        const offered = filterHiddenSkills(
          includeDuplicateOrigins ? catalog : mergeSkillsIntoCatalog({ native: [], catalog }),
          { settings, cwd },
        );
        expect(offered.some((skill) => skill.name === name)).toBe(visible);
      }
    },
  );

  it("reports a stale disabled name once per scope that still holds it", async () => {
    await writeSkill(path.join(synaraBaseDir, "skills", "known"), "known", "Global");

    const inventory = await buildSkillsInventory({
      cwd,
      homeDir,
      synaraBaseDir,
      disabled: { global: ["gone-global"], project: ["gone-project", "known"] },
    });

    const stale = inventory.diagnostics.filter((issue) => issue.code === "stale-disabled");
    expect(stale.map((issue) => issue.skillName).toSorted()).toEqual([
      "gone-global",
      "gone-project",
    ]);
    expect(stale.map((issue) => issue.message)).toEqual([
      "This skill is disabled everywhere but no longer exists on disk.",
      "This skill is disabled in this project but no longer exists on disk.",
    ]);
  });

  it.each(["My_Skill", "con"])("reads a provider skill with non-portable name %s", async (name) => {
    const directory = path.join(homeDir, ".claude", "skills", name);
    await writeSkill(directory, name, "Foreign");
    const inventory = await buildSkillsInventory({ homeDir, synaraBaseDir });
    expect(inventory.entries.map((entry) => entry.name)).toContain(name);
    const read = await readSkillAtPath({
      baseDir: synaraBaseDir,
      homeDir,
      path: path.join(directory, "SKILL.md"),
    });
    expect(read.contents).toContain(name);
    expect(read.writable).toBe(false);
  });

  it("marks a symlinked provider skill without following it into the inventory path", async () => {
    const realDirectory = path.join(root, "linked", "linked-skill");
    await writeSkill(realDirectory, "linked-skill", "Linked");
    await mkdir(path.join(homeDir, ".claude", "skills"), { recursive: true });
    await symlink(realDirectory, path.join(homeDir, ".claude", "skills", "linked-skill"), "dir");

    const inventory = await buildSkillsInventory({ homeDir, synaraBaseDir });
    const copy = inventory.entries.find((entry) => entry.key === "linked-skill")?.copies[0];
    expect(copy?.link).toBe("symlink");
    expect(copy?.readable).toBe(false);
    expect(copy?.realPath).toBe(path.join(await realpath(realDirectory), "SKILL.md"));
    expect(copy?.path).toContain(path.join(".claude", "skills", "linked-skill", "SKILL.md"));
  });

  it("reports a root path that is a file instead of a directory", async () => {
    await mkdir(path.join(homeDir, ".agents"), { recursive: true });
    await writeFile(path.join(homeDir, ".agents", "skills"), "not a directory\n");

    const inventory = await buildSkillsInventory({ homeDir, synaraBaseDir });
    const root = inventory.roots.find((item) => item.path.endsWith(path.join(".agents", "skills")));
    expect(root?.state).toBe("not-directory");
    expect(root?.issues.map((issue) => issue.code)).toContain("root-not-directory");
  });

  it("reports an unreadable skill root", async () => {
    if (process.platform === "win32") return;
    const unreadable = path.join(homeDir, ".grok", "skills");
    await mkdir(unreadable, { recursive: true });
    await chmod(unreadable, 0o000);
    try {
      const inventory = await buildSkillsInventory({ homeDir, synaraBaseDir });
      const root = inventory.roots.find((item) => item.path.endsWith(path.join(".grok", "skills")));
      expect(root?.state).toBe("unreadable");
      expect(root?.issues.map((issue) => issue.code)).toContain("root-unreadable");
    } finally {
      await chmod(unreadable, 0o700);
    }
  });

  it("marks only the open project's own Synara root as writable", async () => {
    const nestedCwd = path.join(root, "repo", "packages", "app");
    await writeSkill(
      path.join(root, "repo", ".synara", "skills", "ancestor"),
      "ancestor",
      "Ancestor",
    );
    await writeSkill(path.join(nestedCwd, ".synara", "skills", "current"), "current", "Current");

    const inventory = await buildSkillsInventory({ cwd: nestedCwd, homeDir, synaraBaseDir });
    const ancestorRoot = inventory.roots.find((item) =>
      item.path.endsWith(path.join("repo", ".synara", "skills")),
    );
    const currentRoot = inventory.roots.find((item) =>
      item.path.endsWith(path.join("packages", "app", ".synara", "skills")),
    );
    expect(ancestorRoot?.writable).toBe(false);
    expect(currentRoot?.writable).toBe(true);
    expect(inventory.entries.find((entry) => entry.key === "ancestor")?.copies[0]?.writable).toBe(
      false,
    );
    expect(inventory.entries.find((entry) => entry.key === "current")?.copies[0]?.writable).toBe(
      true,
    );
  });

  it("uses the same version token as the read operation", async () => {
    const directory = path.join(synaraBaseDir, "skills", "versioned");
    await writeSkill(directory, "versioned", "Versioned");
    const inventory = await buildSkillsInventory({ homeDir, synaraBaseDir });
    const copy = inventory.entries.find((entry) => entry.key === "versioned")?.copies[0];
    const read = await readSkillAtPath({
      baseDir: synaraBaseDir,
      homeDir,
      path: path.join(directory, "SKILL.md"),
    });
    expect(copy?.version).toBe(read.version);
    expect(copy?.version).toMatch(/^sha256:/u);
  });

  it("accepts the inventory version token when deleting", async () => {
    const directory = path.join(synaraBaseDir, "skills", "deletable");
    await writeSkill(directory, "deletable", "Deletable");
    const inventory = await buildSkillsInventory({ homeDir, synaraBaseDir });
    const copy = inventory.entries.find((entry) => entry.key === "deletable")?.copies[0];
    const relative = path.relative(path.join(synaraBaseDir, "skills"), directory);

    const deleted = await deleteSkill({
      baseDir: synaraBaseDir,
      homeDir,
      target: { scope: "global", relativePath: relative },
      ...(copy?.version ? { expectedVersion: copy.version } : {}),
    });

    expect(deleted.trashedPath).toContain(path.join("trash", "skills"));
  });

  it("groups case-only duplicate names across roots", async () => {
    await writeSkill(path.join(synaraBaseDir, "skills", "Foo"), "Foo", "Upper");
    await writeSkill(path.join(homeDir, ".codex", "skills", "foo"), "foo", "Lower");
    const inventory = await buildSkillsInventory({ homeDir, synaraBaseDir });
    const entries = inventory.entries.filter((entry) => entry.key === "foo");
    expect(entries).toHaveLength(1);
    expect(entries[0]?.copies).toHaveLength(2);
  });
});

it("ignores unfinished imports and skips oversized skills before assigning priority", async () => {
  const skills = path.join(synaraBaseDir, "skills");
  await writeSkill(path.join(skills, ".skill-stage-in-progress"), "partial", "Incomplete");
  await writeSkill(path.join(skills, "too-big"), "alpha", "Too big");
  await writeFile(
    path.join(skills, "too-big", "SKILL.md"),
    "---\nname: alpha\n---\n" + "x".repeat(1_000_001),
  );
  await writeSkill(path.join(homeDir, ".agents", "skills", "alpha"), "alpha", "Fallback");
  const input = { homeDir, synaraBaseDir, cwd: null };
  const inv = await buildSkillsInventory(input);
  expect(inv.entries.map((e) => e.description)).toEqual(["Fallback"]);
  expect(inv.diagnostics.some((d) => d.code === "oversized-skill")).toBe(true);
  expect(inv.diagnostics.some((d) => d.path?.includes(".skill-stage-"))).toBe(false);
  expect((await discoverSkillsCatalog(input)).map((e) => e.description)).toEqual(["Fallback"]);
});
it("keeps distinct long invocation names and accepts a UTF-8 BOM", async () => {
  const prefix = "a".repeat(128);
  const skills = path.join(synaraBaseDir, "skills");
  for (const suffix of ["one", "two"])
    await writeSkill(path.join(skills, suffix), prefix + suffix, "Long");
  await writeSkill(path.join(skills, "folder"), "x", "BOM");
  await writeFile(
    path.join(skills, "folder", "SKILL.md"),
    "\uFEFF---\r\nname: bom-name\r\ndescription: BOM\r\n---\r\n",
  );
  const input = { homeDir, synaraBaseDir, cwd: null };
  const inv = await buildSkillsInventory(input);
  expect(inv.entries.map((e) => e.name)).toEqual([prefix + "one", prefix + "two", "bom-name"]);
  expect((await discoverSkillsCatalog(input)).map((e) => e.name).toSorted()).toEqual(
    inv.entries.map((e) => e.name),
  );
});
