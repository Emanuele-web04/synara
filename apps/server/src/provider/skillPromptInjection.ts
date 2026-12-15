import * as fs from "node:fs/promises";
import * as nodePath from "node:path";

import type { ProviderKind, ProviderSkillReference } from "@synara/contracts";

import { pathIsWithin } from "./claudePluginSkills.ts";
import { leadingSlashTokenName } from "./promptSkillReferences.ts";
import { skillNameKey } from "./skillsCatalog.ts";

const MAX_INLINE_SKILL_CONTENT_CHARS = 24_000;

const INLINE_SKILLS_HEADER =
  "The user invoked the following agent skill(s) for this request. Their full " +
  "instructions are included below, so follow them directly; do not look them up or " +
  "load them again with a skill tool. File paths referenced inside a skill are " +
  'relative to its "dir" attribute.';

const CROSS_PROVIDER_SKILL_DIR_NAMES = [
  ".synara",
  ".codex",
  ".cursor",
  ".claude",
  ".agents",
] as const;

function pathSegments(path: string): Set<string> {
  return new Set(
    nodePath
      .normalize(path)
      .split(/[\\/]+/)
      .map((segment) => segment.toLowerCase()),
  );
}

export function shouldInlineSkillForProvider(
  provider: ProviderKind,
  skillPath: string,
  claudeConfigDir?: string,
): boolean {
  const segments = pathSegments(skillPath);
  switch (provider) {
    case "antigravity":
      return true;
    case "codex":
      return [".claude", ".cursor"].some((dir) => segments.has(dir));
    case "cursor":
      return segments.has(".synara");
    case "claudeAgent":
      return (
        !segments.has(".claude") &&
        (claudeConfigDir === undefined ||
          (!pathIsWithin(nodePath.join(claudeConfigDir, "skills"), skillPath) &&
            !pathIsWithin(nodePath.join(claudeConfigDir, "plugins", "cache"), skillPath)))
      );
    case "devin":
      return !(
        [".agents", ".claude", ".codeium", ".cognition", ".devin", ".windsurf"].some((dir) =>
          segments.has(dir),
        ) ||
        ((segments.has(".config") || (segments.has("appdata") && segments.has("roaming"))) &&
          (segments.has("devin") || segments.has("cognition")))
      );
    case "pi":
      return CROSS_PROVIDER_SKILL_DIR_NAMES.some((dir) => segments.has(dir));
    default:
      return true;
  }
}

/** Claude Code loads this skill itself, so its /name must be the first token of the final prompt. */
function claudeNativelyLoadedSkill(
  providerInput: string,
  skills: ReadonlyArray<ProviderSkillReference>,
  claudeConfigDir?: string,
): ProviderSkillReference | undefined {
  const leadingName = leadingSlashTokenName(providerInput);
  if (leadingName === null) return undefined;
  const key = skillNameKey(leadingName);
  return skills.find(
    (skill) =>
      skillNameKey(skill.name) === key &&
      !shouldInlineSkillForProvider("claudeAgent", skill.path, claudeConfigDir),
  );
}

export function selectSkillsToInline(input: {
  readonly provider: ProviderKind;
  readonly skills: ReadonlyArray<ProviderSkillReference>;
  readonly providerInput?: string | undefined;
  readonly claudeConfigDir?: string | undefined;
}): ProviderSkillReference[] {
  if (input.provider !== "claudeAgent") {
    return input.skills.filter((skill) => shouldInlineSkillForProvider(input.provider, skill.path));
  }
  // Mid-sentence or behind Synara's prefixes, /name reaches Claude as plain words, so even a .claude skill must go inline.
  const native =
    input.providerInput === undefined
      ? undefined
      : claudeNativelyLoadedSkill(input.providerInput, input.skills, input.claudeConfigDir);
  return input.skills.filter((skill) => skill !== native);
}

export async function loadInlineSkillBlocks(
  skills: ReadonlyArray<ProviderSkillReference>,
): Promise<ReadonlyMap<string, string>> {
  const entries = await Promise.all(
    skills.map(async (skill): Promise<readonly [string, string] | null> => {
      let content: string;
      try {
        content = await fs.readFile(skill.path, "utf8");
      } catch {
        return null;
      }
      let trimmed = content.trim();
      if (trimmed.length > MAX_INLINE_SKILL_CONTENT_CHARS) {
        trimmed = `${trimmed.slice(0, MAX_INLINE_SKILL_CONTENT_CHARS)}\n[skill content truncated]`;
      }
      const block = `<skill name=${JSON.stringify(skill.name)} dir=${JSON.stringify(
        nodePath.dirname(skill.path),
      )}>\n${trimmed}\n</skill>`;
      return [skill.path, block];
    }),
  );
  return new Map(entries.filter((entry) => entry !== null));
}

export function formatInlineSkillInstructions(input: {
  readonly skills: ReadonlyArray<ProviderSkillReference>;
  readonly blocks: ReadonlyMap<string, string>;
  readonly maxChars: number;
}): string {
  if (input.maxChars <= 0) return "";
  let text = "";
  for (const skill of input.skills) {
    const block = input.blocks.get(skill.path);
    if (block === undefined) continue;
    const candidate =
      text.length === 0 ? `${INLINE_SKILLS_HEADER}\n\n${block}` : `${text}\n\n${block}`;
    if (candidate.length > input.maxChars) {
      break;
    }
    text = candidate;
  }
  return text;
}

export async function buildInlineSkillInstructions(input: {
  readonly provider: ProviderKind;
  readonly skills: ReadonlyArray<ProviderSkillReference>;
  readonly maxChars: number;
  readonly providerInput?: string | undefined;
}): Promise<string> {
  const inlineSkills = selectSkillsToInline(input);
  if (inlineSkills.length === 0 || input.maxChars <= 0) {
    return "";
  }
  return formatInlineSkillInstructions({
    skills: inlineSkills,
    blocks: await loadInlineSkillBlocks(inlineSkills),
    maxChars: input.maxChars,
  });
}
