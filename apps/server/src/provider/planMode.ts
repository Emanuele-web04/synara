import type { ProviderInteractionMode } from "@synara/contracts";

export const PROVIDER_PLAN_MODE_PROMPT_PREFIX = [
  "Synara plan mode is active.",
  "Do not implement or mutate files in this turn. You may inspect or ask targeted questions as needed.",
  "When you are ready to present the final plan, wrap only the final plan markdown in these exact tags:",
  "<proposed_plan>",
  "plan content",
  "</proposed_plan>",
  "Use at most one proposed_plan block. Keep the tags in English exactly as shown.",
].join("\n");

export function withProviderPlanModePrompt(input: {
  readonly text: string;
  readonly interactionMode?: ProviderInteractionMode | undefined;
}): string {
  if (input.interactionMode !== "plan") {
    return input.text;
  }
  const text = input.text.trim();
  return text.length > 0
    ? `${PROVIDER_PLAN_MODE_PROMPT_PREFIX}\n\nUser request:\n${text}`
    : PROVIDER_PLAN_MODE_PROMPT_PREFIX;
}

export function extractProposedPlanMarkdown(text: string | undefined): string | undefined {
  if (!text) return undefined;
  // Search each delimiter once. An interrupted response can end in a long
  // whitespace run, which makes overlapping whitespace captures backtrack.
  const opening = /<proposed_plan>/i.exec(text);
  if (!opening) return undefined;
  const body = text.slice(opening.index + opening[0].length);
  const end = body.search(/<\/proposed_plan>/i);
  return end === -1 ? undefined : body.slice(0, end).trim() || undefined;
}
