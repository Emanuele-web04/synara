// FILE: nativeSlashCommand.ts
// Purpose: Identifies provider-native control prompts that must reach the provider verbatim.
// Layer: Provider prompt policy

const DEVIN_VERBATIM_NATIVE_COMMANDS = new Set([
  "context",
  "goal",
  "handoff",
  "recap",
  "session-stats",
  "share",
]);

/**
 * Devin parses slash commands only as control input, not as a task embedded in
 * Synara project/goal/debug context. Keep the commands Synara delegates to Devin
 * verbatim so they execute natively.
 */
export function isVerbatimDevinNativeCommandPrompt(text: string): boolean {
  const match = /^\/([a-z][a-z0-9_-]*)(?:\s|$)/i.exec(text.trim());
  return match?.[1] !== undefined && DEVIN_VERBATIM_NATIVE_COMMANDS.has(match[1].toLowerCase());
}
