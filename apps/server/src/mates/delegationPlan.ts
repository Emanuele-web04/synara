function withParts(text: string, parts: readonly string[]): string {
  return parts.length > 0 ? `${text.trimEnd()}\n\n${parts.join(" ")}` : text;
}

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
  const allParts = placementParts("");
  const room = maxLength - (allParts.length > 0 ? allParts.join(" ").length + 2 : 0);
  const clipped = room > 1 ? `${brief.trimEnd().slice(0, room - 1)}…` : "";
  return withParts(clipped, placementParts(clipped)).slice(0, maxLength);
}
