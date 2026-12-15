import type { ProviderSkillDescriptor, ProviderSkillReference } from "@synara/contracts";
import { isBuiltInComposerSlashCommandName } from "@synara/shared/composerSlashCommands";

import { skillNameKey } from "./skillsCatalog.ts";

const PROMPT_SKILL_TOKEN_REGEX = /(^|\s)([$/])([a-zA-Z][a-zA-Z0-9_:-]*)(?=[\s.,;!?)]|$)/g;
// Claude Code runs a prompt as a command only when `/name` is its first token.
const LEADING_SLASH_TOKEN_REGEX = /^\/([a-zA-Z][a-zA-Z0-9_:-]*)(?=\s|$)/;

function promptSkillTokenName(match: RegExpMatchArray): string | null {
  const name = match[3]?.replace(/[:-]+$/, "");
  if (!name || (match[2] === "/" && isBuiltInComposerSlashCommandName(name))) return null;
  return name;
}

export function extractPromptSkillTokenNames(text: string): string[] {
  const names: string[] = [];
  const seen = new Set<string>();
  for (const match of text.matchAll(PROMPT_SKILL_TOKEN_REGEX)) {
    const name = promptSkillTokenName(match);
    if (name === null) continue;
    const key = skillNameKey(name);
    if (seen.has(key)) continue;
    seen.add(key);
    names.push(name);
  }
  return names;
}

export function resolvePromptSkillReferences(input: {
  readonly text: string;
  readonly attached?: ReadonlyArray<ProviderSkillReference> | undefined;
  readonly available: ReadonlyArray<ProviderSkillDescriptor>;
}): ProviderSkillReference[] {
  const resolved = [...(input.attached ?? [])];
  const seen = new Set(resolved.map((skill) => skillNameKey(skill.name)));
  const availableByName = new Map<string, ProviderSkillDescriptor>();
  for (const skill of input.available) {
    const key = skillNameKey(skill.name);
    if (skill.enabled && !availableByName.has(key)) availableByName.set(key, skill);
  }
  for (const name of extractPromptSkillTokenNames(input.text)) {
    const key = skillNameKey(name);
    const skill = availableByName.get(key);
    if (!skill || seen.has(key)) continue;
    seen.add(key);
    resolved.push({ name: skill.name, path: skill.path });
  }
  return resolved;
}

export function leadingSlashTokenName(text: string): string | null {
  return LEADING_SLASH_TOKEN_REGEX.exec(text.trimStart())?.[1] ?? null;
}

export function leadingPromptSkillTokenName(text: string): string | null {
  const trimmed = text.trimStart();
  if (!trimmed.startsWith("/")) return null;
  const match = new RegExp(PROMPT_SKILL_TOKEN_REGEX.source).exec(trimmed);
  return match?.index === 0 ? promptSkillTokenName(match) : null;
}
