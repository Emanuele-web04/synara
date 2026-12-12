// FILE: skillEditor.ts
// Purpose: Pure helpers for the skill create/edit/delete dialogs: name validation,
//          the generated SKILL.md template, and root-relative path display.
// Layer: Settings UI logic

import { SkillNamePattern } from "@synara/contracts";

// The contract declares the name rule; the dialog must not carry a second one.
export const SKILL_NAME_PATTERN = SkillNamePattern;

export function validateSkillName(name: string): string | null {
  const trimmed = name.trim();
  if (trimmed.length === 0) return "Enter a skill name.";
  if (trimmed.length > 64) return "Use 64 characters or fewer.";
  if (!SKILL_NAME_PATTERN.test(trimmed)) return "Use lowercase letters, numbers, and dashes.";
  return null;
}

export function validateSkillDescription(description: string): string | null {
  const trimmed = description.trim();
  if (trimmed.length === 0) return "Enter a short description.";
  if (trimmed.length > 4_096) return "Use 4,096 characters or fewer.";
  return null;
}

export function skillContentFor(input: {
  readonly name: string;
  readonly description: string;
  readonly instructions: string;
}): string {
  const body = input.instructions.trim();
  return [
    "---",
    `name: ${JSON.stringify(input.name.trim())}`,
    `description: ${JSON.stringify(input.description.trim())}`,
    "---",
    "",
    `# ${input.name.trim()}`,
    "",
    body.length > 0 ? body : "Describe when this skill applies and the steps to follow.",
    "",
  ].join("\n");
}

/** `rootPath` and `directory` use platform separators; the UI only shows the result. */
export function relativeSkillPath(rootPath: string, directory: string): string {
  const root = rootPath.replace(/[\\/]+$/u, "");
  const target = directory.replace(/[\\/]+$/u, "");
  if (target === root) return ".";
  const prefix = `${root}/`;
  if (target.startsWith(prefix)) return target.slice(prefix.length);
  const windowsPrefix = `${root}\\`;
  if (target.startsWith(windowsPrefix)) return target.slice(windowsPrefix.length);
  const segments = target.split(/[\\/]+/u);
  return segments[segments.length - 1] ?? target;
}

export function skillFolderName(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, "-")
    .replace(/^-+|-+$/gu, "");
}
