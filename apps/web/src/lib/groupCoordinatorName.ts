const GROUP_COORDINATOR_LEGACY_SUFFIX = " Coordinator";

export function isDefaultGroupCoordinatorName(
  name: string | null | undefined,
  candidates: readonly (string | null | undefined)[],
): boolean {
  const trimmed = name?.trim() ?? "";
  if (trimmed.length === 0) {
    return true;
  }
  return candidates.some((candidate) => {
    const groupName = candidate?.trim() ?? "";
    return (
      groupName.length > 0 &&
      (trimmed === groupName || trimmed === `${groupName}${GROUP_COORDINATOR_LEGACY_SUFFIX}`)
    );
  });
}

export function resolveGroupCoordinatorDisplayName(input: {
  readonly coordinatorName: string | null | undefined;
  readonly groupName: string;
  readonly remoteName?: string | null | undefined;
  readonly threadTitle?: string | null | undefined;
}): string {
  const candidates = [input.remoteName ?? input.groupName, input.groupName];
  const threadTitle = input.threadTitle?.trim();
  if (threadTitle && !isDefaultGroupCoordinatorName(threadTitle, candidates)) {
    return threadTitle;
  }
  const coordinatorName = input.coordinatorName?.trim();
  if (coordinatorName && !isDefaultGroupCoordinatorName(coordinatorName, candidates)) {
    return coordinatorName;
  }
  return input.groupName;
}
