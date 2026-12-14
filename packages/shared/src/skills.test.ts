// FILE: skills.test.ts
// Purpose: Locks down the shared visibility helpers used by both the server filters
//          and the settings UI.
// Layer: Shared runtime tests

import type { SkillsServerSettings } from "@synara/contracts";
import { describe, expect, it } from "vitest";

import {
  disabledSkillNamesForCwd,
  isSkillHiddenForPick,
  isSkillNameDisabled,
  normalizeSkillName,
  setSkillNameDisabled,
  setSkillNamesDisabled,
  skillHasGlobalCopy,
  skillReferenceForPick,
} from "./skills.ts";

const settings = (input?: Partial<SkillsServerSettings>): SkillsServerSettings => ({
  disabled: [],
  projectDisabled: {},
  ...input,
});

describe("skill visibility helpers", () => {
  it("normalizes names by trimming and lowercasing", () => {
    expect(normalizeSkillName("  Code Review ")).toBe("code review");
  });

  it("combines global and project disabled names for the requested cwd", () => {
    const value = settings({
      disabled: ["Global"],
      projectDisabled: { "/repo": ["Local"] },
    });
    expect(disabledSkillNamesForCwd(value, "/repo")).toEqual(["global", "local"]);
    expect(disabledSkillNamesForCwd(value, "/other")).toEqual(["global"]);
    expect(disabledSkillNamesForCwd(value, null)).toEqual(["global"]);
  });

  it("answers per-name visibility for global and project scopes", () => {
    const value = settings({
      disabled: ["Global"],
      projectDisabled: { "/repo": ["Local"] },
    });
    expect(isSkillNameDisabled(value, "global", "/repo")).toBe(true);
    expect(isSkillNameDisabled(value, "local", "/repo")).toBe(true);
    expect(isSkillNameDisabled(value, "local", "/other")).toBe(false);
    expect(isSkillNameDisabled(value, "other", "/repo")).toBe(false);
  });

  it("normalizes bulk changes, keeping unrelated names and the original settings", () => {
    const original = ["Kept", "hidden"];
    expect(setSkillNamesDisabled(original, ["New", " new ", "other"], true)).toEqual([
      "hidden",
      "kept",
      "new",
      "other",
    ]);
    expect(setSkillNamesDisabled(original, ["Hidden", "other"], false)).toEqual(["kept"]);
    expect(original).toEqual(["Kept", "hidden"]);
  });

  it("adds and removes one name without dropping the others", () => {
    expect(setSkillNameDisabled(["one", "two"], "Three", true)).toEqual(["one", "three", "two"]);
    expect(setSkillNameDisabled(["one", "two", "three"], "TWO", false)).toEqual(["one", "three"]);
  });
});

describe("one visibility rule for a pick", () => {
  const value = settings({
    disabled: ["Stale", "Shared"],
    projectDisabled: { "/repo": ["Local"] },
  });

  it("reads the copy's scope: only a project copy without a global copy is global-free", () => {
    expect(skillHasGlobalCopy({ scope: "project" })).toBe(false);
    expect(skillHasGlobalCopy({ scope: "project", hasGlobalCopy: true })).toBe(true);
    expect(skillHasGlobalCopy({ scope: "claude" })).toBe(true);
    expect(skillHasGlobalCopy({})).toBe(true);
  });

  it("keeps a global hide off a project copy whose global skill is gone", () => {
    expect(isSkillHiddenForPick(value, "/repo", "stale", false)).toBe(false);
    expect(isSkillHiddenForPick(value, null, "stale", false)).toBe(false);
  });

  it("still refuses a project pick the user hid for that project", () => {
    expect(isSkillHiddenForPick(value, "/repo", "local", false)).toBe(true);
    expect(isSkillHiddenForPick(value, "/other", "local", false)).toBe(false);
  });

  it("still applies a global hide while a global copy of the name exists", () => {
    expect(isSkillHiddenForPick(value, "/repo", "shared", true)).toBe(true);
    expect(isSkillHiddenForPick(value, null, "Shared", true)).toBe(true);
  });

  it("carries the scope a descriptor names onto the pick", () => {
    expect(
      skillReferenceForPick({
        name: "review",
        path: "/repo/.claude/skills/review/SKILL.md",
        scope: "project",
      }),
    ).toEqual({ name: "review", path: "/repo/.claude/skills/review/SKILL.md", scope: "project" });
    expect(
      skillReferenceForPick({
        name: "review",
        path: "/repo/.claude/skills/review/SKILL.md",
        scope: "project",
        hasGlobalCopy: true,
      }),
    ).toEqual({
      name: "review",
      path: "/repo/.claude/skills/review/SKILL.md",
      scope: "project",
      hasGlobalCopy: true,
    });
    expect(skillReferenceForPick({ name: "review", path: "/home/.claude/skills/review" })).toEqual({
      name: "review",
      path: "/home/.claude/skills/review",
    });
  });
});
