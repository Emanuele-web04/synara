// FILE: delegationPlan.ts
// Purpose: The brief a hand-off between mates carries to the target's chat, with the project and
//          branch the asking mate named.
// Layer: Pure domain logic (no I/O)
// Exports: briefWithPlacement

function withParts(text: string, parts: readonly string[]): string {
  return parts.length > 0 ? `${text.trimEnd()}\n\n${parts.join(" ")}` : text;
}

/**
 * The brief a hand-off carries when the asker named where the work runs, so the target
 * still sees it: "Project: synara. Start from branch fix-x." after the brief. Unchanged when
 * nothing was named or the brief already says it. Within `maxLength` the brief is clipped, never
 * the placement: the target must not start in the wrong project or from the wrong branch.
 */
export function briefWithPlacement(
  brief: string,
  placement: { readonly projectName?: string | null; readonly baseRef?: string | null },
  maxLength = Number.POSITIVE_INFINITY,
): string {
  const projectName = placement.projectName?.trim();
  const baseRef = placement.baseRef?.trim();
  const placementParts = (text: string) => {
    const parts: string[] = [];
    if (projectName && !text.includes(projectName)) parts.push(`Project: ${projectName}.`);
    if (baseRef && !text.includes(baseRef)) parts.push(`Start from branch ${baseRef}.`);
    return parts;
  };
  const whole = withParts(brief, placementParts(brief));
  if (whole.length <= maxLength) return whole;
  // Clip the brief to leave room for every part, then name what the clipped brief no longer says.
  const allParts = placementParts("");
  const room = maxLength - (allParts.length > 0 ? allParts.join(" ").length + 2 : 0);
  const clipped = room > 1 ? `${brief.trimEnd().slice(0, room - 1)}…` : "";
  return withParts(clipped, placementParts(clipped)).slice(0, maxLength);
}
