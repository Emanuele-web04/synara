// FILE: skillsSettingsModel.test.ts
// Purpose: Locks down Settings -> Skills grouping for duplicate provider skill copies.
// Layer: Web settings logic tests

import type {
  ProviderSkillDescriptor,
  SkillCopy,
  SkillEntry,
  SkillInventoryResult,
} from "@synara/contracts";
import { describe, expect, it } from "vitest";

import {
  buildSettingsSkillGroups,
  buildSettingsSkillSectionsFromGroups,
  buildSkillIssueSummary,
  buildSkillManagerView,
  canCopyEntry,
  canDeleteEntry,
  canEditEntry,
  canRevealEntry,
  filterSkillEntries,
  formatSkillOriginLabel,
  formatSkillRootLabel,
  skillVisibilityForScope,
} from "./skillsSettingsModel";

function skill(partial: Partial<ProviderSkillDescriptor>): ProviderSkillDescriptor {
  return {
    name: "example",
    enabled: true,
    path: "/tmp/example/SKILL.md",
    ...partial,
  };
}

function copy(partial: Partial<SkillCopy> & { name: string }): SkillCopy {
  const { name, ...rest } = partial;
  const origin = rest.origin ?? "synara";
  const scope = rest.scope ?? "global";
  return {
    id: `${name}-${origin}-${scope}`,
    rootId: `${origin}-root`,
    path: `/Users/test/skills/${name}/SKILL.md`,
    directory: `/Users/test/skills/${name}`,
    link: "real",
    origin,
    scope,
    enabled: true,
    visible: true,
    writable: true,
    active: true,
    sizeBytes: 1_024,
    issues: [],
    ...rest,
    name,
  };
}

function entry(
  partial: Partial<SkillEntry> & { name: string; copies: ReadonlyArray<SkillCopy> },
): SkillEntry {
  const { name, copies, ...rest } = partial;
  return {
    key: name,
    disabled: false,
    issues: [],
    ...rest,
    name,
    copies,
  };
}

function inventory(overrides: Partial<SkillInventoryResult> = {}): SkillInventoryResult {
  return {
    entries: [],
    roots: [],
    diagnostics: [],
    disabled: { global: [], project: [] },
    synaraSkillsDir: "/Users/test/.synara/skills",
    generatedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

function managerEntry(
  built: SkillInventoryResult,
  name: string,
  scope: "global" | "project" = "global",
) {
  const found = buildSkillManagerView(built, { query: "", scope }).entries.find(
    (item) => item.name === name,
  );
  if (!found) throw new Error(`missing manager entry ${name}`);
  return found;
}

describe("buildSkillManagerView", () => {
  it("reports an empty view for an empty inventory", () => {
    const view = buildSkillManagerView(inventory(), { query: "", scope: "global" });

    expect(view).toEqual({
      entries: [],
      sections: [],
      counts: { total: 0, visible: 0, hidden: 0, issues: 0, copies: 0 },
      diagnostics: [],
      empty: true,
    });
  });

  it("orders sections: attention, portable, origins, then project", () => {
    const built = inventory({
      entries: [
        entry({
          name: "portable-review",
          copies: [copy({ name: "portable-review", origin: "synara" })],
        }),
        entry({ name: "codex-skill", copies: [copy({ name: "codex-skill", origin: "codex" })] }),
        entry({ name: "claude-skill", copies: [copy({ name: "claude-skill", origin: "claude" })] }),
        entry({
          name: "project-skill",
          copies: [
            copy({
              name: "project-skill",
              origin: "project",
              scope: "project",
              path: "/Users/test/project/.skills/project-skill/SKILL.md",
            }),
          ],
        }),
        entry({
          name: "needs-fix",
          copies: [copy({ name: "needs-fix", origin: "synara" })],
          issues: [
            {
              code: "missing-description",
              severity: "warning",
              message: "No description in frontmatter",
              path: "/Users/test/skills/needs-fix/SKILL.md",
            },
          ],
        }),
      ],
    });

    expect(
      buildSkillManagerView(built, { query: "", scope: "project" }).sections.map((section) => [
        section.title,
        section.entries.map((item) => item.name),
      ]),
    ).toEqual([
      ["Needs attention", ["needs-fix"]],
      ["Portable skills", ["portable-review"]],
      ["From Codex", ["codex-skill"]],
      ["From Claude", ["claude-skill"]],
      ["Project skills", ["project-skill"]],
    ]);

    expect(
      buildSkillManagerView(built, { query: "", scope: "global" }).entries.map((item) => item.name),
    ).toEqual(["portable-review", "codex-skill", "claude-skill", "needs-fix"]);
  });

  it("labels active and shadowed copies and marks hidden entries", () => {
    const built = inventory({
      entries: [
        entry({
          name: "shared",
          copies: [
            copy({
              name: "shared",
              origin: "synara",
              path: "/Users/test/.synara/skills/shared/SKILL.md",
            }),
            copy({
              name: "shared",
              origin: "codex",
              path: "/Users/test/.codex/skills/shared/SKILL.md",
              active: false,
              shadowedBy: "/Users/test/.synara/skills/shared/SKILL.md",
            }),
          ],
        }),
        entry({
          name: "shadow-only",
          copies: [copy({ name: "shadow-only", origin: "claude", active: false })],
        }),
        entry({
          name: "gone",
          copies: [copy({ name: "gone", origin: "cursor", visible: false })],
        }),
      ],
    });

    const view = buildSkillManagerView(built, { query: "", scope: "global" });
    const shared = view.entries.find((item) => item.name === "shared");
    expect(shared?.status).toBe("active");
    expect(shared?.copies.map((item) => item.label)).toEqual(["Active", "Shadowed"]);
    expect(shared?.primaryCopy?.origin).toBe("synara");

    expect(view.entries.find((item) => item.name === "shadow-only")?.status).toBe("shadowed");
    const gone = view.entries.find((item) => item.name === "gone");
    expect(gone?.status).toBe("hidden");
    expect(gone?.visible).toBe(false);
    expect(gone?.disabled).toBe(true);
    expect(view.counts.hidden).toBe(1);
    expect(view.counts.copies).toBe(4);
  });

  it("searches name, path, origin, and provider names", () => {
    const built = inventory({
      entries: [
        entry({ name: "check-code", copies: [copy({ name: "check-code", origin: "codex" })] }),
        entry({
          name: "zeta",
          copies: [
            copy({
              name: "zeta",
              origin: "claude",
              path: "/Users/test/skills/needle-helper/SKILL.md",
              provider: "claudeAgent",
            }),
          ],
        }),
      ],
    });

    const all = buildSkillManagerView(built, { query: "", scope: "global" }).entries;
    expect(filterSkillEntries(all, "")).toEqual(all);

    const byName = buildSkillManagerView(built, { query: "check", scope: "global" });
    expect(byName.entries.map((item) => item.name)).toEqual(["check-code"]);
    expect(byName.counts).toMatchObject({ total: 2, visible: 1 });

    const byPath = buildSkillManagerView(built, { query: "needle-helper", scope: "global" });
    expect(byPath.entries.map((item) => item.name)).toEqual(["zeta"]);

    const byProvider = buildSkillManagerView(built, { query: "claude", scope: "global" });
    expect(byProvider.entries.map((item) => item.name)).toEqual(["zeta"]);

    expect(buildSkillManagerView(built, { query: "no-such-skill", scope: "global" }).empty).toBe(
      true,
    );
  });

  it("filters by selected provider", () => {
    const built = inventory({
      entries: [
        entry({ name: "codex-only", copies: [copy({ name: "codex-only", origin: "codex" })] }),
        entry({ name: "claude-only", copies: [copy({ name: "claude-only", origin: "claude" })] }),
      ],
    });

    const view = buildSkillManagerView(built, {
      query: "",
      scope: "global",
      selectedProvider: "claudeAgent",
    });
    expect(view.entries.map((item) => item.name)).toEqual(["claude-only"]);
    expect(view.counts.total).toBe(1);
  });

  it("merges split inventory rows for one skill name", () => {
    const first = copy({ name: "dup", id: "dup-a", origin: "codex" });
    const second = copy({ name: "dup", id: "dup-b", origin: "claude", active: false });
    const built = inventory({
      entries: [
        entry({ key: "dup", name: "dup", copies: [first] }),
        entry({ key: "dup-again", name: "dup", copies: [second] }),
      ],
    });

    const view = buildSkillManagerView(built, { query: "", scope: "global" });
    expect(view.entries).toHaveLength(1);
    expect(view.entries[0]?.copies.map((item) => item.id)).toEqual(["dup-a", "dup-b"]);
    expect(view.counts.copies).toBe(2);
  });

  it("includes stale disabled names in diagnostics and issue count", () => {
    const built = inventory({
      entries: [entry({ name: "known", copies: [copy({ name: "known" })] })],
      disabled: { global: ["known", "gone-global"], project: ["gone-project"] },
    });

    const view = buildSkillManagerView(built, { query: "", scope: "global" });
    expect(view.diagnostics.filter((issue) => issue.code === "stale-disabled")).toHaveLength(2);
    expect(view.counts.issues).toBe(2);

    const summary = buildSkillIssueSummary(built);
    expect(summary).toContainEqual({
      code: "stale-disabled",
      label: "Disabled skill no longer exists",
      count: 2,
      paths: [],
    });
  });
});

describe("skillVisibilityForScope", () => {
  // The server decides visibility per scope; these entries carry what it would
  // return, so the UI only maps a visible copy onto a checkbox.
  it("shows a global hide as off, and makes the project row read-only", () => {
    const built = inventory({
      entries: [
        entry({
          name: "toggle",
          copies: [
            copy({ name: "toggle", visible: false }),
            copy({ name: "toggle", origin: "project", scope: "project", visible: false }),
          ],
        }),
      ],
      disabled: { global: ["toggle"], project: [] },
    });
    const toggle = managerEntry(built, "toggle");

    expect(skillVisibilityForScope(toggle, "global")).toEqual({
      checked: false,
      disabled: false,
    });
    expect(skillVisibilityForScope(toggle, "project")).toEqual({
      checked: false,
      disabled: true,
      reason: "global",
    });
  });

  it("disables the toggle when the skill is not available in that scope", () => {
    const built = inventory({
      entries: [
        entry({
          name: "project-only",
          copies: [copy({ name: "project-only", origin: "project", scope: "project" })],
        }),
      ],
    });
    const projectOnly = managerEntry(built, "project-only", "project");

    expect(skillVisibilityForScope(projectOnly, "global")).toEqual({
      checked: false,
      disabled: true,
      reason: "project",
    });
    expect(skillVisibilityForScope(projectOnly, "project")).toEqual({
      checked: true,
      disabled: false,
    });
  });

  it("keeps a hidden global skill switchable so it can be re-enabled", () => {
    const built = inventory({
      entries: [
        entry({ name: "invisible", copies: [copy({ name: "invisible", visible: false })] }),
      ],
      disabled: { global: ["invisible"], project: [] },
    });

    expect(skillVisibilityForScope(managerEntry(built, "invisible"), "global")).toEqual({
      checked: false,
      disabled: false,
    });
  });

  it("shows a project-only skill as on once the server ignores a stale global name", () => {
    // The stale name is inert server-side (no global copy left), so the row is
    // genuinely enabled and the toggle says so instead of needing a clearing write.
    const built = inventory({
      entries: [
        entry({
          name: "project-only",
          copies: [copy({ name: "project-only", origin: "project", scope: "project" })],
        }),
      ],
      disabled: { global: ["project-only"], project: [] },
    });

    expect(
      skillVisibilityForScope(managerEntry(built, "project-only", "project"), "project"),
    ).toEqual({ checked: true, disabled: false });
  });

  it("shows a project-scoped hide as off while the global row stays on", () => {
    const built = inventory({
      entries: [
        entry({
          name: "scoped",
          copies: [
            copy({ name: "scoped" }),
            copy({ name: "scoped", origin: "project", scope: "project", visible: false }),
          ],
        }),
      ],
      disabled: { global: [], project: ["scoped"] },
    });
    const scoped = managerEntry(built, "scoped", "project");

    expect(skillVisibilityForScope(scoped, "global")).toEqual({ checked: true, disabled: false });
    expect(skillVisibilityForScope(scoped, "project")).toEqual({ checked: true, disabled: false });
  });
});

describe("buildSkillIssueSummary", () => {
  it("groups issues by code and counts unique paths for the view", () => {
    const built = inventory({
      entries: [
        entry({
          name: "alpha",
          copies: [copy({ name: "alpha" })],
          issues: [
            {
              code: "missing-description",
              severity: "warning",
              message: "No description",
              path: "/Users/test/skills/alpha/SKILL.md",
            },
          ],
        }),
      ],
      diagnostics: [
        {
          code: "missing-description",
          severity: "warning",
          message: "No description either",
          path: "/Users/test/skills/alpha/SKILL.md",
        },
        {
          code: "broken-symlink",
          severity: "error",
          message: "Broken link",
          path: "/Users/test/skills/beta/SKILL.md",
        },
      ],
    });

    const summary = buildSkillIssueSummary(built);
    expect(summary.map((item) => item.code)).toEqual(["broken-symlink", "missing-description"]);
    expect(summary.find((item) => item.code === "missing-description")).toMatchObject({
      count: 2,
      paths: ["/Users/test/skills/alpha/SKILL.md"],
    });

    // One entry issue and one diagnostic share a path, so this counts once.
    expect(buildSkillManagerView(built, { query: "", scope: "global" }).counts.issues).toBe(2);
  });

  it("returns no summary items for a clean inventory", () => {
    expect(buildSkillIssueSummary(inventory())).toEqual([]);
  });
});

describe("action eligibility", () => {
  it("uses a writable copy for edit and delete even when the active copy is read-only", () => {
    const built = inventory({
      entries: [
        entry({ name: "editable", copies: [copy({ name: "editable" })] }),
        entry({ name: "readonly", copies: [copy({ name: "readonly", writable: false })] }),
        entry({
          name: "broken",
          copies: [copy({ name: "broken", link: "broken" })],
        }),
      ],
    });

    const editable = managerEntry(built, "editable");
    expect(
      [canEditEntry, canDeleteEntry, canCopyEntry, canRevealEntry].map((check) => check(editable)),
    ).toEqual([true, true, true, true]);

    const readonly = managerEntry(built, "readonly");
    expect(canEditEntry(readonly)).toBe(false);
    expect(canDeleteEntry(readonly)).toBe(false);
    expect(canCopyEntry(readonly)).toBe(true);
    expect(canRevealEntry(readonly)).toBe(true);

    const broken = managerEntry(built, "broken");
    expect(canCopyEntry(broken)).toBe(false);
    expect(canRevealEntry(broken)).toBe(true);

    const shared = inventory({
      entries: [
        entry({
          name: "shared",
          copies: [
            copy({ name: "shared", origin: "claude", writable: false, active: true }),
            copy({ name: "shared", origin: "synara", active: false }),
          ],
        }),
      ],
    });
    const sharedEntry = managerEntry(shared, "shared");
    expect(sharedEntry.primaryCopy?.origin).toBe("claude");
    expect(sharedEntry.actionCopy?.origin).toBe("synara");
    expect(canEditEntry(sharedEntry)).toBe(true);
    expect(canDeleteEntry(sharedEntry)).toBe(true);
  });

  it("prefers the copy from the visible scope for edit and delete", () => {
    const built = inventory({
      entries: [
        entry({
          name: "scoped",
          copies: [
            copy({
              name: "scoped",
              scope: "global",
              directory: "/Users/test/.synara/skills/scoped",
              path: "/Users/test/.synara/skills/scoped/SKILL.md",
            }),
            copy({
              name: "scoped",
              scope: "project",
              directory: "/Users/test/repo/.synara/skills/scoped",
              path: "/Users/test/repo/.synara/skills/scoped/SKILL.md",
            }),
          ],
        }),
      ],
    });

    expect(managerEntry(built, "scoped", "project").actionCopy?.directory).toBe(
      "/Users/test/repo/.synara/skills/scoped",
    );
    expect(managerEntry(built, "scoped", "global").actionCopy?.directory).toBe(
      "/Users/test/.synara/skills/scoped",
    );
  });
});

describe("formatSkillOriginLabel", () => {
  it("renders origin and root labels", () => {
    expect(formatSkillOriginLabel("synara")).toBe("Synara");
    expect(formatSkillOriginLabel("claude")).toBe("Claude");
    expect(formatSkillOriginLabel("claudePlugin")).toBe("Claude plugins");
    expect(formatSkillOriginLabel("agents")).toBe("Shared (.agents)");
    expect(formatSkillRootLabel({ origin: "codex", scope: "project" })).toBe("Codex (project)");
  });
});

describe("buildSettingsSkillGroups", () => {
  it("renders duplicate provider copies as one shared skill group", () => {
    const groups = buildSettingsSkillGroups([
      skill({
        name: "check-code",
        description: "Codex copy",
        path: "/Users/test/.codex/skills/check-code/SKILL.md",
        scope: "codex",
      }),
      skill({
        name: "check-code",
        description: "Claude copy",
        path: "/Users/test/.claude/skills/check-code/SKILL.md",
        scope: "claude",
      }),
      skill({
        name: "cursor-only",
        path: "/Users/test/.cursor/skills/cursor-only/SKILL.md",
        scope: "cursor",
      }),
    ]);

    const shared = groups.find((group) => group.key === "check-code");
    expect(shared?.section).toBe("shared");
    expect(shared?.providers).toEqual(["codex", "claudeAgent"]);
    expect(shared?.sources.map((source) => source.origin)).toEqual(["codex", "claude"]);
    expect(shared?.sources.map((source) => source.skill.path)).toEqual([
      "/Users/test/.codex/skills/check-code/SKILL.md",
      "/Users/test/.claude/skills/check-code/SKILL.md",
    ]);

    const cursorOnly = groups.find((group) => group.key === "cursor-only");
    expect(cursorOnly?.section).toBe("cursor");
    expect(cursorOnly?.providers).toEqual(["cursor"]);
    const sections = buildSettingsSkillSectionsFromGroups(groups);
    expect(sections.map((section) => section.title)).toEqual(["Shared skills", "From Cursor"]);
    expect(sections[0]?.groups.map((group) => group.key)).toEqual(["check-code"]);
  });

  it("does not show provider icons for shared alias-only skills", () => {
    const groups = buildSettingsSkillGroups([
      skill({
        name: "portable-review",
        description: "Shared standard copy",
        path: "/Users/test/.agents/skills/portable-review/SKILL.md",
        scope: "agents",
      }),
    ]);

    expect(groups[0]?.providers).toEqual([]);
    expect(groups[0]?.section).toBe("agents");
  });
});
