// FILE: delegationPlan.ts
// Purpose: The brief a hand-off between mates carries to the target's chat, with the project and
//          branch the asking mate named.
// Layer: Pure domain logic (no I/O)
// Exports: briefWithPlacement

/**
 * The brief a hand-off carries when the asker named where the work runs, so the target
 * still sees it: "Project: synara. Start from branch fix-x." after the brief. Unchanged when
 * nothing was named or the brief already says it.
 */
export function briefWithPlacement(
  brief: string,
  placement: { readonly projectName?: string | null; readonly baseRef?: string | null },
): string {
  const parts: string[] = [];
  const projectName = placement.projectName?.trim();
  const baseRef = placement.baseRef?.trim();
  if (projectName && !brief.includes(projectName)) parts.push(`Project: ${projectName}.`);
  if (baseRef && !brief.includes(baseRef)) parts.push(`Start from branch ${baseRef}.`);
  return parts.length > 0 ? `${brief.trimEnd()}\n\n${parts.join(" ")}` : brief;
}
