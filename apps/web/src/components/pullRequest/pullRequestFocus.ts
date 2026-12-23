import type { PullRequestDetailInput } from "@synara/contracts";

export function isFocusInsideRightDock(activeElement: Element | null): boolean {
  return activeElement?.closest("[data-right-dock-content]") != null;
}

/** Prefer exact project context, then remote identity: an aggregate row may reselect its local context after the URL clears. */
export function focusPullRequestRow(
  root: ParentNode,
  input: Pick<PullRequestDetailInput, "projectId" | "repository" | "number">,
): boolean {
  const repository = input.repository.toLowerCase();
  const candidates = Array.from(
    root.querySelectorAll<HTMLButtonElement>("button[data-pull-request-row]"),
  ).filter(
    (candidate) =>
      candidate.dataset.repository?.toLowerCase() === repository &&
      candidate.dataset.pullRequestNumber === String(input.number),
  );
  const row =
    candidates.find((candidate) => candidate.dataset.projectId === input.projectId) ??
    candidates[0];
  if (!row) return false;
  row.focus({ preventScroll: true });
  return true;
}
