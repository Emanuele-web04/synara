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
  buildSkillIssueSummary,
  buildSkillManagerView,
  canCopyEntry,
  canDeleteEntry,
  canEditEntry,
  canRevealEntry,
  filterSkillEntries,
  formatSkillOriginLabel,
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
    expect(shared?.copies.map((item) => item.active)).toEqual([true, false]);
    expect(shared?.primaryCopy?.origin).toBe("synara");

    expect(view.entries.find((item) => item.name === "shadow-only")?.status).toBe("shadowed");
    const gone = view.entries.find((item) => item.name === "gone");
    expect(gone?.status).toBe("hidden");
    expect(gone?.visible).toBe(false);
    expect(gone?.disabled).toBe(true);
    expect(view.entries.filter((entry) => entry.disabled)).toEqual([gone]);
    expect(view.entries.flatMap((entry) => entry.copies)).toHaveLength(4);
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

    const byPath = buildSkillManagerView(built, { query: "needle-helper", scope: "global" });
    expect(byPath.entries.map((item) => item.name)).toEqual(["zeta"]);

    const byProvider = buildSkillManagerView(built, { query: "claude", scope: "global" });
    expect(byProvider.entries.map((item) => item.name)).toEqual(["zeta"]);

    expect(buildSkillManagerView(built, { query: "no-such-skill", scope: "global" }).empty).toBe(
      true,
    );
  });

  it("filters by source without changing the active provider copy", () => {
    const built = inventory({
      entries: [
        entry({ name: "codex-only", copies: [copy({ name: "codex-only", origin: "codex" })] }),
        entry({
          name: "shared",
          copies: [
            copy({ name: "shared", origin: "codex" }),
            copy({ name: "shared", origin: "claude", active: false }),
          ],
        }),
      ],
    });
    const view = buildSkillManagerView(built, { query: "", scope: "global", source: "claude" });
    expect(view.entries).toMatchObject([{ name: "shared", primaryCopy: { origin: "codex" } }]);
  });

  it("reports the server's diagnostics without re-deriving them", () => {
    const stale = {
      code: "stale-disabled" as const,
      severity: "info" as const,
      message: "This skill is disabled everywhere but no longer exists on disk.",
      skillName: "gone-global",
    };
    const built = inventory({
      entries: [entry({ name: "known", copies: [copy({ name: "known" })] })],
      disabled: { global: ["gone-global"], project: [] },
      diagnostics: [stale],
    });

    expect(buildSkillIssueSummary(built)).toContainEqual({
      code: "stale-disabled",
      label: "Disabled skill no longer exists",
      count: 1,
      paths: [],
    });
  });
});

describe("skillVisibilityForScope", () => {
  // The server decides visibility per scope; these entries carry what it would
  // return, so the UI only maps a visible copy onto a checkbox.
  const on = { checked: true, disabled: false };
  const off = { checked: false, disabled: false };
  const blocked = { checked: false, disabled: true, reason: "global" };
  const unavailable = { checked: false, disabled: true, reason: "project" };

  it.each([
    { copies: "both", hide: "global", global: off, project: blocked },
    { copies: "global", hide: "global", global: off, project: blocked },
    { copies: "project", hide: "none", global: unavailable, project: on },
    { copies: "project", hide: "global", global: unavailable, project: on },
    { copies: "both", hide: "project", global: on, project: off },
  ])("resolves $copies copies with $hide hide", ({ copies, hide, global, project }) => {
    const name = "toggle";
    const built = inventory({
      entries: [
        entry({
          name,
          copies: [
            ...(copies === "project" ? [] : [copy({ name, visible: hide !== "global" })]),
            ...(copies === "global"
              ? []
              : [copy({ name, origin: "project", scope: "project", visible: project.checked })]),
          ],
        }),
      ],
      disabled: {
        global: hide === "global" ? [name] : [],
        project: hide === "project" ? [name] : [],
      },
    });
    const row = managerEntry(built, name, "project");
    expect(skillVisibilityForScope(built, row, "global")).toEqual(global);
    expect(skillVisibilityForScope(built, row, "project")).toEqual(project);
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
  });

  it("returns no summary items for a clean inventory", () => {
    expect(buildSkillIssueSummary(inventory())).toEqual([]);
  });
});

describe("action eligibility", () => {
  it("keeps edit and delete on the selected copy even when another copy is writable", () => {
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
    expect(sharedEntry.actionCopy).toBeNull();
    expect(canEditEntry(sharedEntry)).toBe(false);
    expect(canDeleteEntry(sharedEntry)).toBe(false);
  });

  it("prefers the copy from the visible scope for edit and delete", () => {
    const built = inventory({
      entries: [
        entry({
          name: "scoped",
          copies: [
            copy({
              name: "scoped",
              active: false,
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

    expect(
      groups.map(({ displayName, primarySkill }) => [displayName, primarySkill.scope]),
    ).toEqual([
      ["check-code", "codex"],
      ["cursor-only", "cursor"],
    ]);
  });
});
