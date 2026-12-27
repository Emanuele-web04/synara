import type { SpaceId } from "@synara/contracts";

import type { ThreadStatusPill } from "../components/Sidebar.logic";
import type { Project } from "../types";

export type SpaceActivityTone = "attention" | "running" | "completed";

const TONE_PRIORITY: Record<SpaceActivityTone, number> = { attention: 3, running: 2, completed: 1 };

function spaceActivityTone(status: ThreadStatusPill): SpaceActivityTone {
  switch (status.label) {
    case "Working":
    case "Connecting":
    case "In Background":
    case "Preparing worktree":
      return "running";
    case "Completed":
      return "completed";
    default:
      return "attention";
  }
}

/** What each Space's dot shows: the most pressing status among its projects. */
export function resolveSpaceActivity(
  projects: Iterable<{
    readonly project: Pick<Project, "spaceId">;
    readonly status: ThreadStatusPill | null;
  }>,
): Map<SpaceId | null, SpaceActivityTone> {
  const activity = new Map<SpaceId | null, SpaceActivityTone>();
  for (const { project, status } of projects) {
    if (!status) continue;
    const tone = spaceActivityTone(status);
    const spaceId = project.spaceId ?? null;
    const current = activity.get(spaceId);
    if (!current || TONE_PRIORITY[tone] > TONE_PRIORITY[current]) activity.set(spaceId, tone);
  }
  return activity;
}
