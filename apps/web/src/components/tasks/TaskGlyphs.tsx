// FILE: TaskGlyphs.tsx
// Purpose: Linear-style glyphs for the Tasks view — the status circle whose shape and
//          color say what a delegated agent is doing, the status the user gave the to-do (list
//          view, Beta), the priority bars, and a label's dot.
// Layer: Tasks UI component
// Exports: TaskStatusGlyph, TaskStatusChip, TodoStatusGlyph, TaskPriorityGlyph, TaskLabelDot

import type { TodoPriority, TodoStatus } from "@synara/contracts";

import { GitHubLabelDot } from "~/components/pullRequest/GitHubLabelChips";
import { STATUS_GLYPH_CUTOUT_STROKE, StatusChip } from "~/components/ui/status-chip";
import { PROJECT_COLORS, projectColorValue } from "~/lib/projectAppearance";
import { hashLabelSeed } from "~/lib/subagentPresentation";
import { cn } from "~/lib/utils";
import type { TaskStatusKind } from "./tasks.logic";

// One row per status: the glyph's ink, and the pill classes for statuses that name an
// agent's activity (nothing for plain or done to-dos, which have no chip).
const STATUS_TONE: Record<TaskStatusKind, { glyph: string; chip?: string }> = {
  todo: { glyph: "text-[var(--color-text-foreground-tertiary)]" },
  starting: {
    glyph: "text-[var(--color-text-foreground-tertiary)]",
    chip: "bg-muted text-muted-foreground",
  },
  running: { glyph: "text-info", chip: "bg-info/12 text-info" },
  needs: { glyph: "text-warning", chip: "bg-warning/14 text-warning" },
  review: { glyph: "text-status-merged", chip: "bg-status-merged/14 text-status-merged" },
  stopped: { glyph: "text-status-failure", chip: "bg-status-failure/12 text-status-failure" },
  done: { glyph: "text-[var(--color-text-foreground-tertiary)]" },
};

/** The pill naming what a delegated agent is doing; nothing for plain or done to-dos. */
export function TaskStatusChip({ kind, label }: { kind: TaskStatusKind; label: string }) {
  const chipClass = STATUS_TONE[kind].chip;
  if (!chipClass) return null;
  return (
    <StatusChip variant="pill" pulse={kind === "running"} className={chipClass}>
      {label}
    </StatusChip>
  );
}

// Statuses drawn as a solid disc with a mark cut out of it.
const DISC_MARKS = {
  done: { d: "M5 8.2l2 2 4-4.2", strokeWidth: 1.6 },
  needs: { d: "M8 4.6v4M8 11.2v.2", strokeWidth: 1.7 },
  stopped: { d: "M5.7 5.7l4.6 4.6M10.3 5.7l-4.6 4.6", strokeWidth: 1.6 },
} as const;

function DiscGlyph({ mark, className }: { mark: keyof typeof DISC_MARKS; className: string }) {
  const { d, strokeWidth } = DISC_MARKS[mark];
  return (
    <svg viewBox="0 0 16 16" className={className} aria-hidden>
      <circle cx="8" cy="8" r="7" fill="currentColor" />
      <path
        d={d}
        fill="none"
        stroke={STATUS_GLYPH_CUTOUT_STROKE}
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/** A ring, dashed or filled like a pie up to `fill`. */
function RingGlyph({
  className,
  dashed = false,
  fill,
}: {
  className: string;
  dashed?: boolean;
  fill?: "half" | "most";
}) {
  return (
    <svg viewBox="0 0 16 16" fill="none" className={className} aria-hidden>
      <circle
        cx="8"
        cy="8"
        r="6.25"
        stroke="currentColor"
        strokeWidth="1.4"
        {...(dashed ? { strokeDasharray: "2.2 2.2" } : {})}
      />
      {fill ? (
        <path
          d={fill === "half" ? "M8 3.5a4.5 4.5 0 0 1 0 9z" : "M8 8V3.5a4.5 4.5 0 1 1-4.5 4.5z"}
          fill="currentColor"
        />
      ) : null}
    </svg>
  );
}

const TODO_STATUS_TONE: Record<TodoStatus, string> = {
  backlog: "text-[var(--color-text-foreground-tertiary)]",
  todo: "text-[var(--color-text-foreground-tertiary)]",
  in_progress: "text-warning",
  in_review: "text-status-success",
  done: "text-[var(--color-text-foreground-tertiary)]",
  canceled: "text-[var(--color-text-foreground-tertiary)]",
};

/** Where the user says the to-do stands; the agent's own state is TaskStatusGlyph's. */
export function TodoStatusGlyph({
  status,
  className,
}: {
  status: TodoStatus;
  className?: string | undefined;
}) {
  const classes = cn("size-4 shrink-0", TODO_STATUS_TONE[status], className);
  switch (status) {
    case "done":
      return <DiscGlyph mark="done" className={classes} />;
    case "canceled":
      return <DiscGlyph mark="stopped" className={classes} />;
    case "backlog":
      return <RingGlyph dashed className={classes} />;
    case "todo":
      return <RingGlyph className={classes} />;
    case "in_progress":
      return <RingGlyph fill="half" className={classes} />;
    case "in_review":
      return <RingGlyph fill="most" className={classes} />;
  }
}

/** A label's dot: its name picks one of the project colors, so it is the same everywhere. */
export function TaskLabelDot({ name }: { name: string }) {
  const color = PROJECT_COLORS[hashLabelSeed(name.toLowerCase()) % PROJECT_COLORS.length]!;
  return <GitHubLabelDot color={projectColorValue(color)} className="size-2" />;
}

export function TaskStatusGlyph({
  kind,
  className,
  animated = true,
}: {
  kind: TaskStatusKind;
  className?: string | undefined;
  /** False keeps the running spinner still, e.g. on a section header. */
  animated?: boolean;
}) {
  const classes = cn("size-4 shrink-0", STATUS_TONE[kind].glyph, className);
  switch (kind) {
    case "done":
    case "needs":
    case "stopped":
      return <DiscGlyph mark={kind} className={classes} />;
    case "review":
      return <RingGlyph fill="half" className={classes} />;
    case "running":
      return (
        <svg
          viewBox="0 0 16 16"
          fill="none"
          className={cn(classes, animated && "animate-spin-stepped")}
          aria-hidden
        >
          <circle
            cx="8"
            cy="8"
            r="6.25"
            stroke="currentColor"
            strokeOpacity=".3"
            strokeWidth="1.5"
          />
          <path
            d="M8 1.75a6.25 6.25 0 0 1 6.25 6.25"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
          />
        </svg>
      );
    case "starting":
    case "todo":
      return <RingGlyph dashed={kind === "starting"} className={classes} />;
  }
}

export function TaskPriorityGlyph({
  priority,
  className,
}: {
  priority: TodoPriority;
  className?: string | undefined;
}) {
  if (priority === "urgent") {
    return (
      <svg
        viewBox="0 0 16 16"
        className={cn("size-3.5 shrink-0 text-status-failure", className)}
        aria-hidden
      >
        <rect x="1.5" y="1.5" width="13" height="13" rx="3.5" fill="currentColor" />
        <path
          d="M8 4.6v4M8 11v.3"
          stroke={STATUS_GLYPH_CUTOUT_STROKE}
          strokeWidth="1.7"
          strokeLinecap="round"
        />
      </svg>
    );
  }
  if (priority === "none") {
    return (
      <svg
        viewBox="0 0 16 16"
        className={cn("size-3.5 shrink-0 text-[var(--color-text-foreground-tertiary)]", className)}
        aria-hidden
      >
        <path
          d="M2.5 8h2M7 8h2M11.5 8h2"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinecap="round"
        />
      </svg>
    );
  }
  const level = priority === "high" ? 3 : priority === "medium" ? 2 : 1;
  return (
    <svg
      viewBox="0 0 16 16"
      className={cn("size-3.5 shrink-0 text-muted-foreground", className)}
      aria-hidden
    >
      <rect x="2" y="9.5" width="2.6" height="4.5" rx=".9" fill="currentColor" />
      <rect
        x="6.7"
        y="6.2"
        width="2.6"
        height="7.8"
        rx=".9"
        fill="currentColor"
        opacity={level >= 2 ? 1 : 0.3}
      />
      <rect
        x="11.4"
        y="3"
        width="2.6"
        height="11"
        rx=".9"
        fill="currentColor"
        opacity={level >= 3 ? 1 : 0.3}
      />
    </svg>
  );
}
