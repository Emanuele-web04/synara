// FILE: delegationPlan.ts
// Purpose: How a hand-off between mates runs (HoloBot's delegate): in "do" mode Synara starts the
//          target mate's task in its Hub at once; in "ask" mode the brief goes to the target's
//          chat and the target decides. Picks the project the task runs in from the target's
//          scope, and says why a "do" hand-off falls back to the chat.
// Layer: Pure domain logic (no I/O)
// Exports: planDelegation, briefWithPlacement, renderDirectTaskBrief, directDelegationRequestId,
//          directDelegationTaskKey, isDirectDelegationRequest

export type DelegationMode = "do" | "ask";

/** A project in the target mate's scope; `isRepo` when it is a Git repository. */
export interface DelegationProjectCandidate {
  readonly id: string;
  readonly title: string;
  readonly isRepo: boolean;
}

export type DelegationPlan =
  /** Start the target's task in `projectId` now. */
  | { readonly kind: "task"; readonly projectId: string }
  /** Send the brief to the target's chat (today's path). */
  | {
      readonly kind: "ask";
      readonly reason: "asked" | "asks-before-starting" | "no-repository";
    }
  /** Refused: the model must fix the call (the message says how). */
  | { readonly kind: "error"; readonly message: string };

/** How many projects an error names before "+N more". */
const LISTED_PROJECTS_MAX = 12;

const listProjects = (candidates: readonly DelegationProjectCandidate[]) => {
  const named = candidates
    .slice(0, LISTED_PROJECTS_MAX)
    .map((project) => `${project.title} (${project.id})`)
    .join(", ");
  const more = candidates.length - LISTED_PROJECTS_MAX;
  return more > 0 ? `${named} +${more} more` : named;
};

/**
 * Where a hand-off to `targetName` runs. "ask", or a target that asks before starting, keeps the
 * chat path (its Start card still decides). Otherwise: a named `requestedProjectId` must be in the
 * target's scope; without one, the target's only repository is used, several need a choice, and
 * none falls back to the chat.
 */
export function planDelegation(input: {
  readonly mode: DelegationMode;
  readonly targetName: string;
  readonly autonomy: "auto" | "ask";
  readonly requestedProjectId: string | null;
  readonly candidates: readonly DelegationProjectCandidate[];
}): DelegationPlan {
  if (input.mode === "ask") return { kind: "ask", reason: "asked" };
  if (input.requestedProjectId !== null) {
    const named = input.candidates.find((project) => project.id === input.requestedProjectId);
    if (!named) {
      return {
        kind: "error",
        message:
          input.candidates.length > 0
            ? `${input.targetName} does not work in project ${input.requestedProjectId}. Its projects: ${listProjects(input.candidates)}.`
            : `${input.targetName} has no project in its scope; use mode "ask" or another mate.`,
      };
    }
  }
  if (input.autonomy === "ask") return { kind: "ask", reason: "asks-before-starting" };
  if (input.requestedProjectId !== null) {
    return { kind: "task", projectId: input.requestedProjectId };
  }
  const repositories = input.candidates.filter((project) => project.isRepo);
  if (repositories.length === 1) return { kind: "task", projectId: repositories[0]!.id };
  if (repositories.length > 1) {
    return {
      kind: "error",
      message: `${input.targetName} works in several repositories; pass projectId with one of: ${listProjects(repositories)}.`,
    };
  }
  return { kind: "ask", reason: "no-repository" };
}

/**
 * The brief a chat hand-off carries when the asker named where the work runs, so the target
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

/**
 * The brief of the task Synara starts for a "do" hand-off. The target mate never reads the brief
 * before its task starts, so this adds what it would have put in itself: who asked, its scope
 * paths and pinned skills, and the house ending of every task brief.
 */
export function renderDirectTaskBrief(input: {
  readonly brief: string;
  readonly fromName: string;
  readonly target: {
    readonly name: string;
    readonly role: string;
    readonly scopePaths: readonly string[];
    readonly pinnedSkills: readonly { readonly name: string; readonly path: string }[];
  };
}): string {
  const { target } = input;
  const lines = [
    input.brief.trim(),
    "",
    `${input.fromName} handed this to ${target.name} (${target.role.trim() || "general"}).`,
  ];
  if (target.scopePaths.length > 0) {
    lines.push(
      `Keep your changes inside ${target.scopePaths.join(", ")}; changes outside them are flagged to the user.`,
    );
  }
  if (target.pinnedSkills.length > 0) {
    lines.push("Pinned skills (read the SKILL.md and follow it whenever it applies):");
    for (const skill of target.pinnedSkills) lines.push(`- ${skill.name}: ${skill.path}`);
  }
  lines.push(
    "When done, commit your work on this branch, then say what you did and what you did not verify, in at most 3 lines.",
  );
  return lines.join("\n");
}

const DIRECT_REQUEST_PREFIX = "mates:";

/**
 * The Hub request id of the task Synara starts for a "do" hand-off. The delegation finds its task
 * by it, so nothing else needs storing: a delegation with such a task is a direct one.
 */
export const directDelegationRequestId = (delegationId: string) =>
  `${DIRECT_REQUEST_PREFIX}${delegationId}`;

/** The Hub task key of that task: its own key, so it never replays another task of the request. */
export const directDelegationTaskKey = (delegationId: string) =>
  `delegation:${delegationId.toLowerCase()}`;

export const isDirectDelegationRequest = (requestId: string, delegationId: string) =>
  requestId === directDelegationRequestId(delegationId);
