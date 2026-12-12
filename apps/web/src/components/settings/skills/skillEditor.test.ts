// FILE: skillEditor.test.ts
// Purpose: Locks down the pure editor helpers used by the create/edit/delete dialogs.
// Layer: Settings UI tests

import { describe, expect, it } from "vitest";

import {
  relativeSkillPath,
  skillContentFor,
  skillFolderName,
  SKILL_NAME_PATTERN,
  validateSkillDescription,
  validateSkillName,
} from "./skillEditor";

describe("skill editor helpers", () => {
  it("validates a portable skill name", () => {
    expect(validateSkillName("code-review")).toBeNull();
    expect(validateSkillName("Code Review")).toBe("Use lowercase letters, numbers, and dashes.");
    expect(validateSkillName("")).toBe("Enter a skill name.");
    expect(validateSkillName("a".repeat(65))).toBe("Use 64 characters or fewer.");
    expect(SKILL_NAME_PATTERN.test("code-review")).toBe(true);
  });

  it("accepts exactly the names the contract schema accepts", () => {
    // The contract's SkillNamePattern allows leading, trailing and doubled dashes,
    // so the dialog accepts them too; the dialog is not a stricter schema than
    // the one the server stores.
    for (const name of ["my--skill", "my-skill-", "a"]) {
      expect(SKILL_NAME_PATTERN.test(name)).toBe(true);
      expect(validateSkillName(name)).toBeNull();
    }
    for (const name of ["-my-skill", "My Skill", "my_skill"]) {
      expect(SKILL_NAME_PATTERN.test(name)).toBe(false);
      expect(validateSkillName(name)).toBe("Use lowercase letters, numbers, and dashes.");
    }
  });

  it("validates a description and builds the SKILL.md template", () => {
    expect(validateSkillDescription("Use when reviewing code.")).toBeNull();
    expect(validateSkillDescription("")).toBe("Enter a short description.");
    expect(
      skillContentFor({
        name: "code-review",
        description: "Review code.",
        instructions: "Read the diff.",
      }),
    ).toBe(
      '---\nname: "code-review"\ndescription: "Review code."\n---\n\n# code-review\n\nRead the diff.\n',
    );
  });

  it("derives a relative path from the copy directory", () => {
    expect(relativeSkillPath("/home/.synara/skills", "/home/.synara/skills/alpha")).toBe("alpha");
    expect(relativeSkillPath("/home/.synara/skills", "/home/.synara/skills/plugin/alpha")).toBe(
      "plugin/alpha",
    );
    expect(relativeSkillPath("C:\\skills", "C:\\skills\\alpha")).toBe("alpha");
    expect(relativeSkillPath("/home/.synara/skills", "/outside/alpha")).toBe("alpha");
  });

  it("slugifies a display name for the destination folder", () => {
    expect(skillFolderName("Code Review!")).toBe("code-review");
    expect(skillFolderName("  Already-Slugged  ")).toBe("already-slugged");
  });
});
