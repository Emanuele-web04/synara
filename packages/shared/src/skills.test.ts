// FILE: skills.test.ts
// Purpose: Locks down the shared visibility helpers used by both the server filters
//          and the settings UI.
// Layer: Shared runtime tests

import type { SkillsServerSettings } from "@synara/contracts";
import { describe, expect, it } from "vitest";

import {
  disabledSkillNamesForCwd,
  isSkillNameDisabled,
  normalizeSkillName,
  setSkillNameDisabled,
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

  it("adds and removes one name without dropping the others", () => {
    expect(setSkillNameDisabled(["one", "two"], "Three", true)).toEqual(["one", "three", "two"]);
    expect(setSkillNameDisabled(["one", "two", "three"], "TWO", false)).toEqual(["one", "three"]);
  });
});
