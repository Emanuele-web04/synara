// FILE: projectNotes.ts
// Purpose: Shared project notes (HoloBot's notes.rs): what every mate is told about the
//          repositories in its scope, written by Synara from the Hub work records of ALL mates with
//          no model call. Per project: the work in flight (who, task, branch) and the tasks that
//          ended in the last 7 days (outcome, PR number and state, merged or not, branch, the
//          task's own one-line result), newest first and capped, so mates working in the same
//          repository know what the others did.
// Layer: Pure domain logic (no I/O)
// Exports: buildProjectNotes, ProjectNotes, ProjectNotesTask, PROJECT_NOTES_* limits

import type { HubWorkState } from "@synara/contracts";
import { threadMentionPathForThreadId } from "@synara/shared/threadMentions";

// Identifiers must be usable exactly as rendered. Omit an unusual ID instead of clipping it
// into the ID of another project or task. The mate can still look it up with the list tools.
export const isProjectNoteId = (id: string) => /^[a-zA-Z0-9._:-]{1,256}$/u.test(id);

/** Lines per project, in flight first, then the finished tasks newest first. */
export const PROJECT_NOTES_LINES = 12;
/** Tasks in flight listed per project (the newest), so finished work still shows. */
export const PROJECT_NOTES_IN_FLIGHT = 6;
/** Finished tasks older than this are history, not news. */
export const PROJECT_NOTES_WINDOW_MS = 7 * 24 * 60 * 60_000;
/** Projects listed at most (the most recently active), for a mate whose scope is every project. */
export const PROJECT_NOTES_MAX_PROJECTS = 4;

const TITLE_MAX = 80;
const SUMMARY_MAX = 140;
const NAME_MAX = 40;
const BRANCH_MAX = 80;

const IN_FLIGHT_STATES: ReadonlySet<HubWorkState> = new Set([
  "queued",
  "starting",
  "working",
  "waiting",
]);

const IN_FLIGHT_WORDS: Partial<Record<HubWorkState, string>> = {
  queued: "Queued",
  starting: "Starting",
  working: "Working",
  waiting: "Waiting on the user",
};

/** One Hub work record as the notes see it, with what Synara saw on its thread. */
export interface ProjectNotesTask {
  /** The repository project the task runs in (the record's target project). */
  readonly projectId: string;
  /** The mate whose Hub holds the task. */
  readonly mateName: string;
  readonly title: string;
  readonly state: HubWorkState;
  readonly updatedAt: string;
  readonly threadId: string | null;
  readonly attention?:
    | "approval"
    | "question"
    | "resuming"
    | "limit"
    | "interrupted"
    | "error"
    | undefined;
  readonly branch: string | null;
  readonly pr: {
    readonly number: number;
    readonly state: "open" | "closed" | "merged";
    readonly isDraft?: boolean | undefined;
  } | null;
  readonly resultSummary: string | null;
}

export interface ProjectNotes {
  readonly projectId: string;
  readonly projectName: string;
  /** Plain one-line notes, newest first (in flight before finished). */
  readonly lines: readonly string[];
}

/**
 * Agent and user text as one line of the notes: control characters and line breaks become
 * spaces, angle brackets are neutralized so a title can never close the context's tags, and the
 * text is cut at `max` characters.
 */
function oneLine(text: string, max: number): string {
  const flat = text
    // eslint-disable-next-line no-control-regex -- stripping control characters is the point
    .replace(/[\x00-\x1F\x7F-\x9F]+/g, " ")
    .replace(/</g, "‹")
    .replace(/>/g, "›")
    .replace(/\s+/g, " ")
    .trim();
  return flat.length <= max ? flat : `${flat.slice(0, max - 1).trimEnd()}…`;
}

const time = (iso: string) => Date.parse(iso) || 0;

function prPart(task: ProjectNotesTask): string {
  const { pr } = task;
  if (!pr) return "no PR";
  if (pr.state === "merged") return `PR #${pr.number} merged`;
  if (pr.state === "closed") return `PR #${pr.number} closed, not merged`;
  return `PR #${pr.number} ${pr.isDraft ? "draft" : "open"}, not merged`;
}

const ATTENTION = {
  approval: "Needs approval",
  question: "Needs an answer",
  resuming: "Resuming automatically",
  limit: "Waiting for usage limit reset",
  interrupted: "Interrupted",
  error: "Last turn failed",
} as const;

function inFlightLine(task: ProjectNotesTask): string {
  return [
    `${task.attention ? ATTENTION[task.attention] : (IN_FLIGHT_WORDS[task.state] ?? "Working")}: "${oneLine(task.title, TITLE_MAX)}"`,
    oneLine(task.mateName, NAME_MAX),
    ...(task.branch ? [`branch ${oneLine(task.branch, BRANCH_MAX)}`] : []),
    ...(task.pr ? [prPart(task)] : []),
  ].join(" · ");
}

function finishedLine(task: ProjectNotesTask): string {
  const outcome =
    task.pr?.state === "merged"
      ? "Merged"
      : task.state === "failed"
        ? "Failed"
        : task.state === "cancelled"
          ? "Stopped"
          : task.attention
            ? ATTENTION[task.attention]
            : task.state === "idle"
              ? "Idle"
              : "Done";
  const summary = task.resultSummary?.trim() ? oneLine(task.resultSummary, SUMMARY_MAX) : null;
  return [
    task.updatedAt.slice(0, 10),
    `${outcome} "${oneLine(task.title, TITLE_MAX)}"`,
    oneLine(task.mateName, NAME_MAX),
    prPart(task),
    ...(task.branch ? [`branch ${oneLine(task.branch, BRANCH_MAX)}`] : []),
    ...(summary ? [summary] : []),
  ].join(" · ");
}

/**
 * The notes for each project `covers` accepts that has anything to tell, the most recently active
 * first (at most PROJECT_NOTES_MAX_PROJECTS). A project's name falls back to its id.
 */
export function buildProjectNotes(input: {
  readonly tasks: readonly ProjectNotesTask[];
  readonly projectNames: ReadonlyMap<string, string>;
  readonly covers: (projectId: string) => boolean;
  readonly nowMs: number;
}): ProjectNotes[] {
  const byProject = new Map<string, ProjectNotesTask[]>();
  for (const task of input.tasks) {
    if (!input.covers(task.projectId)) continue;
    const inFlight = IN_FLIGHT_STATES.has(task.state);
    if (!inFlight && input.nowMs - time(task.updatedAt) > PROJECT_NOTES_WINDOW_MS) continue;
    const list = byProject.get(task.projectId) ?? [];
    list.push(task);
    byProject.set(task.projectId, list);
  }
  const newestFirst = (left: ProjectNotesTask, right: ProjectNotesTask) =>
    time(right.updatedAt) - time(left.updatedAt);
  const projects = [...byProject.entries()].map(([projectId, tasks]) => {
    const sorted = tasks.toSorted(newestFirst);
    const inFlight = sorted
      .filter((task) => IN_FLIGHT_STATES.has(task.state))
      .slice(0, PROJECT_NOTES_IN_FLIGHT);
    const finished = sorted.filter((task) => !IN_FLIGHT_STATES.has(task.state));
    return {
      newest: time(sorted[0]!.updatedAt),
      notes: {
        projectId,
        projectName: oneLine(input.projectNames.get(projectId) ?? projectId, NAME_MAX),
        lines: [...inFlight, ...finished].slice(0, PROJECT_NOTES_LINES).map((task) => {
          const line = IN_FLIGHT_STATES.has(task.state) ? inFlightLine(task) : finishedLine(task);
          return task.threadId && isProjectNoteId(task.threadId)
            ? `${line} [${threadMentionPathForThreadId(task.threadId)}]`
            : line;
        }),
      } satisfies ProjectNotes,
    };
  });
  return projects
    .toSorted((left, right) => right.newest - left.newest)
    .slice(0, PROJECT_NOTES_MAX_PROJECTS)
    .map((project) => project.notes);
}
