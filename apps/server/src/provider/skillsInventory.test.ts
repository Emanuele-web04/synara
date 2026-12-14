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
import { buildSkillsInventory } from "./skillsInventory.ts";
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

  it("hides a skill for the project that disabled it, whichever copy it has", async () => {
    await writeSkill(path.join(synaraBaseDir, "skills", "scoped"), "scoped", "Global");
    await writeSkill(path.join(cwd, ".synara", "skills", "scoped"), "scoped", "Local");

    const inventory = await buildSkillsInventory({
      cwd,
      homeDir,
      synaraBaseDir,
      disabled: { global: [], project: ["scoped"] },
    });

    const entry = inventory.entries.find((item) => item.key === "scoped");
    expect(entry?.copies.every((copy) => !copy.visible)).toBe(true);
    expect(entry?.disabled).toBe(true);
  });

  it("does not let a stale global name hide a project-only skill", async () => {
    await writeSkill(path.join(cwd, ".synara", "skills", "local-only"), "local-only", "Local");

    const inventory = await buildSkillsInventory({
      cwd,
      homeDir,
      synaraBaseDir,
      disabled: { global: ["local-only"], project: [] },
    });

    const entry = inventory.entries.find((item) => item.key === "local-only");
    expect(entry?.copies[0]?.visible).toBe(true);
    expect(entry?.disabled).toBe(false);
  });

  it("hides a project copy when the global scope hides a skill that still has a global copy", async () => {
    await writeSkill(path.join(synaraBaseDir, "skills", "everywhere"), "everywhere", "Global");
    await writeSkill(path.join(cwd, ".synara", "skills", "everywhere"), "everywhere", "Local");

    const inventory = await buildSkillsInventory({
      cwd,
      homeDir,
      synaraBaseDir,
      disabled: { global: ["everywhere"], project: [] },
    });

    const entry = inventory.entries.find((item) => item.key === "everywhere");
    expect(entry?.copies.every((copy) => !copy.visible)).toBe(true);
    expect(entry?.disabled).toBe(true);
  });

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

  it("still lists and reads a foreign skill whose name the manager would refuse to create", async () => {
    const directory = path.join(homeDir, ".claude", "skills", "My_Skill");
    await writeSkill(directory, "My_Skill", "Foreign");

    const inventory = await buildSkillsInventory({ homeDir, synaraBaseDir });
    expect(inventory.entries.map((entry) => entry.name)).toContain("My_Skill");

    const read = await readSkillAtPath({
      baseDir: synaraBaseDir,
      homeDir,
      path: path.join(directory, "SKILL.md"),
    });
    expect(read.contents).toContain("My_Skill");
    expect(read.writable).toBe(false);
  });

  it("still lists and reads a foreign skill whose folder name is a Windows device", async () => {
    const directory = path.join(homeDir, ".claude", "skills", "con");
    await writeSkill(directory, "con", "Foreign device name");

    const inventory = await buildSkillsInventory({ homeDir, synaraBaseDir });
    expect(inventory.entries.map((entry) => entry.name)).toContain("con");

    const read = await readSkillAtPath({
      baseDir: synaraBaseDir,
      homeDir,
      path: path.join(directory, "SKILL.md"),
    });
    expect(read.contents).toContain("Foreign device name");
    expect(read.writable).toBe(false);
  });

  it("agrees with invocation about a project-only skill whose stale global name is gone", async () => {
    await writeSkill(path.join(cwd, ".synara", "skills", "local-only"), "local-only", "Local");
    const settings = { disabled: ["local-only"], projectDisabled: {} };

    const inventory = await buildSkillsInventory({
      cwd,
      homeDir,
      synaraBaseDir,
      disabled: { global: settings.disabled, project: [] },
    });
    const offered = filterHiddenSkills(
      await discoverSkillsCatalog({ cwd, homeDir, synaraBaseDir, includeDuplicateOrigins: true }),
      { settings, cwd },
    );

    // Display and invocation must give the same answer for the same skill.
    const entry = inventory.entries.find((item) => item.key === "local-only");
    expect(entry?.copies.some((copy) => copy.visible)).toBe(true);
    expect(offered.map((skill) => skill.name)).toContain("local-only");
  });

  it("agrees with invocation when a project copy shadows a globally hidden skill", async () => {
    await writeSkill(path.join(synaraBaseDir, "skills", "everywhere"), "everywhere", "Global");
    await writeSkill(path.join(cwd, ".synara", "skills", "everywhere"), "everywhere", "Local");
    const settings = { disabled: ["everywhere"], projectDisabled: {} };

    const inventory = await buildSkillsInventory({
      cwd,
      homeDir,
      synaraBaseDir,
      disabled: { global: settings.disabled, project: [] },
    });
    // The production path: one copy per name out of discovery, merged with the
    // provider-native results, then filtered for the prompt.
    const offered = filterHiddenSkills(
      mergeSkillsIntoCatalog({
        native: [],
        catalog: await discoverSkillsCatalog({ cwd, homeDir, synaraBaseDir }),
      }),
      { settings, cwd },
    );

    // The settings row says hidden, so the prompt must not receive the skill.
    expect(inventory.entries.find((item) => item.key === "everywhere")?.disabled).toBe(true);
    expect(offered.map((skill) => skill.name)).not.toContain("everywhere");
  });

  it("agrees with invocation about a skill hidden for this project", async () => {
    await writeSkill(path.join(cwd, ".synara", "skills", "hidden-here"), "hidden-here", "Local");
    const settings = { disabled: [], projectDisabled: { [cwd]: ["hidden-here"] } };

    const inventory = await buildSkillsInventory({
      cwd,
      homeDir,
      synaraBaseDir,
      disabled: { global: [], project: settings.projectDisabled[cwd] ?? [] },
    });
    const offered = filterHiddenSkills(
      await discoverSkillsCatalog({ cwd, homeDir, synaraBaseDir, includeDuplicateOrigins: true }),
      { settings, cwd },
    );

    const entry = inventory.entries.find((item) => item.key === "hidden-here");
    expect(entry?.copies.every((copy) => !copy.visible)).toBe(true);
    expect(offered.map((skill) => skill.name)).not.toContain("hidden-here");
  });

  it("marks a symlinked provider skill without following it into the inventory path", async () => {
    const realDirectory = path.join(root, "linked", "linked-skill");
    await writeSkill(realDirectory, "linked-skill", "Linked");
    await mkdir(path.join(homeDir, ".claude", "skills"), { recursive: true });
    await symlink(realDirectory, path.join(homeDir, ".claude", "skills", "linked-skill"), "dir");

    const inventory = await buildSkillsInventory({ homeDir, synaraBaseDir });
    const copy = inventory.entries.find((entry) => entry.key === "linked-skill")?.copies[0];
    expect(copy?.link).toBe("symlink");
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
