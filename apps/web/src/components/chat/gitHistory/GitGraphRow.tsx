// FILE: GitGraphRow.tsx
// Purpose: One commit row in the history view: the lane/dot SVG drawn from the
//          layout plus the shared subject/author/sha summary.
// Layer: Git history UI

import type { GitHistoryCommit, GitStashEntry } from "@synara/contracts";
import type { MouseEvent as ReactMouseEvent } from "react";
import { memo } from "react";

import { ArchiveIcon } from "~/lib/icons";
import { cn } from "~/lib/utils";
import { DiffStat } from "../DiffStatLabel";
import { GitAuthorAvatar } from "./GitAuthorAvatar";
import { GitCommitRefBadges } from "./GitCommitRefBadges";
import { gitGraphLaneColor } from "./gitBranchColors";
import { splitCommitSubject } from "./gitCommitRowText";
import {
  GIT_GRAPH_LANE_WIDTH,
  GIT_GRAPH_ROW_HEIGHT,
  type GitGraphLane,
  type GitGraphRow,
} from "./gitGraphLayout";

/** Height of the day label between two days of commits; shorter than a commit row. */
export const GIT_HISTORY_DAY_ROW_HEIGHT = 26;

/** Dash pattern of the line from the working-tree row down to the checked-out commit. */
const WORKING_TREE_DASH = "2 3";

/**
 * Free space a row keeps after its last lane. The svg ends flush with the last lane at
 * `laneCount * laneWidth`; this gutter is added after it, so a lane never sits under the
 * list's scrollbar or against the row's rounded right edge.
 */
export const GIT_GRAPH_SCROLLBAR_GUTTER = 16;

/**
 * Columns shown by default. The commit graph is laid out to a *fixed* column width rather
 * than to the pane: a pane-sized graph repaints (and re-measures) the whole list every time
 * the vertical scrollbar appears, which reset the scroll position, and it squeezed the commit
 * text on a branch-heavy walk. Beyond this many lanes the graph scrolls sideways on its own.
 * 36 leaves room for a full 24-branch selection plus the lanes their merge history opens.
 */
export const GIT_GRAPH_COLUMN_LANE_LIMIT = 36;

/** Width of the graph SVG for a row that draws `laneCount` columns. */
export function gitGraphSvgWidth(laneCount: number): number {
  return Math.max(1, laneCount) * GIT_GRAPH_LANE_WIDTH + GIT_GRAPH_SCROLLBAR_GUTTER;
}

/** Width of the svg alone: flush with the last lane, so `laneCount * laneWidth`. */
export function gitGraphLaneWidth(laneCount: number): number {
  return Math.max(1, laneCount) * GIT_GRAPH_LANE_WIDTH;
}

/** Width of the graph column for a whole layout: the widest row, up to the column cap. */
export function gitGraphColumnWidth(layout: { readonly laneCount: number }): number {
  return gitGraphSvgWidth(Math.min(Math.max(1, layout.laneCount), GIT_GRAPH_COLUMN_LANE_LIMIT));
}

function laneCenter(lane: number, laneWidth: number): number {
  return lane * laneWidth + laneWidth / 2;
}

function buildCurve(
  fromLane: number,
  toLane: number,
  fromY: number,
  toY: number,
  laneWidth: number,
): string {
  const fromX = laneCenter(fromLane, laneWidth);
  const toX = laneCenter(toLane, laneWidth);
  if (fromX === toX) {
    return `M ${fromX} ${fromY} L ${toX} ${toY}`;
  }
  const controlY = (fromY + toY) / 2;
  return `M ${fromX} ${fromY} C ${fromX} ${controlY}, ${toX} ${controlY}, ${toX} ${toY}`;
}

/**
 * A lane that has to move columns bends into the new column over the top half of the row
 * and runs straight down from the commit's height. Branch edges use the bottom half, so a
 * lane handoff and a branch leaving the commit meet at the dot instead of running side by
 * side through the row, and two lanes moving together keep their normal spacing.
 */
function buildLaneShiftPath(
  fromLane: number,
  toLane: number,
  midY: number,
  bottomY: number,
  laneWidth: number,
): string {
  const fromX = laneCenter(fromLane, laneWidth);
  const toX = laneCenter(toLane, laneWidth);
  if (fromX === toX) {
    return `M ${fromX} 0 L ${fromX} ${bottomY}`;
  }
  const controlY = midY / 2;
  return `M ${fromX} 0 C ${fromX} ${controlY}, ${toX} ${controlY}, ${toX} ${midY} L ${toX} ${bottomY}`;
}

/**
 * A branch edge starts at the commit dot's centre. The dot's dark centre covers the join,
 * so the branch still reads as leaving that commit without a visible seam.
 */

/**
 * A row spans the list unless the graph is wider than the column it reserved. An inline
 * `width` always beats the `w-full` class, so writing it unconditionally shrank every row
 * to its graph and left no room for the subject.
 */
function rowStyle(columnWidth: number | undefined, graphWidth: number) {
  const width = Math.max(columnWidth ?? 0, graphWidth);
  return columnWidth === undefined || width <= columnWidth
    ? { height: GIT_GRAPH_ROW_HEIGHT }
    : { height: GIT_GRAPH_ROW_HEIGHT, width, minWidth: width };
}

const COMMIT_ROW_CLASS_NAME =
  "@container flex w-full min-w-0 items-center gap-2 overflow-hidden rounded-md py-0 pl-1 pr-2 text-left";

/**
 * Subject plus the author/time column shared by graph and flat rows. The day header above
 * the rows carries the date, so a row keeps only its clock time; the author is an avatar
 * (name on hover) and the sha lives in the detail, which leaves the subject the width.
 */
function CommitRowSummary(props: {
  commit: GitHistoryCommit;
  authorLabel: string;
  timeLabel: string;
  /** Full date and time for the row's hover title. */
  dateTimeLabel: string;
  remoteNames?: readonly string[];
  onRefContextMenu?: (
    commit: GitHistoryCommit,
    ref: GitHistoryCommit["refs"][number],
    event: ReactMouseEvent,
  ) => void;
}) {
  const { commit, onRefContextMenu } = props;
  const subject = splitCommitSubject(commit.subject);
  // A merge repeats what its branch already said, so it steps back like the prefix does.
  const isMerge = commit.parents.length > 1;
  return (
    <>
      <GitCommitRefBadges
        commit={commit}
        maxVisible={2}
        {...(props.remoteNames ? { remoteNames: props.remoteNames } : {})}
        {...(onRefContextMenu ? { onRefContextMenu } : {})}
      />
      <span className="min-w-0 flex-1 truncate text-ui">
        {subject.prefix ? (
          <span className="text-muted-foreground">{`${subject.prefix} `}</span>
        ) : null}
        <span className={isMerge ? "text-muted-foreground" : "text-foreground"}>
          {subject.text}
        </span>
        {subject.pullRequest ? (
          <span className="text-muted-foreground/70">{` #${subject.pullRequest}`}</span>
        ) : null}
      </span>
      <span className="hidden shrink-0 items-center gap-2 text-ui-xs text-muted-foreground @min-[16rem]:flex">
        <span title={props.authorLabel} className="flex">
          <GitAuthorAvatar name={props.authorLabel} email={commit.authorEmail} />
        </span>
        <span
          data-git-row-time=""
          className="min-w-[3.25rem] text-right tabular-nums"
          title={props.dateTimeLabel}
        >
          {props.timeLabel}
        </span>
      </span>
    </>
  );
}

export const GitGraphCommitRow = memo(function GitGraphCommitRow(props: {
  commit: GitHistoryCommit;
  row: GitGraphRow;
  selected: boolean;
  onSelect: (sha: string) => void;
  /** Width of the graph column shared by every row (see `gitGraphColumnWidth`). */
  columnWidth?: number;
  authorLabel: string;
  timeLabel: string;
  dateTimeLabel: string;
  remoteNames?: readonly string[];
  onRefContextMenu?: (
    commit: GitHistoryCommit,
    ref: GitHistoryCommit["refs"][number],
    event: ReactMouseEvent,
  ) => void;
  onContextMenu?: (commit: GitHistoryCommit, event: ReactMouseEvent) => void;
  /** The working-tree row sits directly above: a dashed line runs down into this dot. */
  workingTreeAbove?: boolean;
}) {
  const { commit, row } = props;
  const height = GIT_GRAPH_ROW_HEIGHT;
  const laneWidth = GIT_GRAPH_LANE_WIDTH;
  // The row draws every lane it carries. Its width comes from the graph column — the same
  // width for every row — so a scrollbar appearing mid-session never re-measures the list;
  // with fewer lanes than the column the SVG still fills it, with more it is wider and the
  // list scrolls sideways.
  const width = gitGraphSvgWidth(row.laneCount);
  const laneCountWidth = gitGraphLaneWidth(row.laneCount);
  const mid = height / 2;
  const commitX = laneCenter(row.lane, laneWidth);
  const color = gitGraphLaneColor(row.color);
  const isCheckedOut = commit.refs.some((ref) => ref.kind === "head");
  // A junction is a commit where a branch leaves or two lines meet: a merge opens a parent
  // lane, a fork arrives on more than one lane, and a lane handoff moves a lane into or out
  // of the dot's column. A small dark centre marks that point so the exact commit is
  // readable without enlarging the dot, and it hides the branch line inside the dot so the
  // junction stays crisp on hover and selection.
  // Only a real merge (several parents) or a fork (several children arriving on more than
  // one lane) is a junction. A one-parent commit that merely joins a lane, or a lane that
  // happens to hand off through its column, keeps a plain dot.
  const isJunction = commit.parents.length > 1 || row.convergingLanes.length > 0;

  return (
    <button
      type="button"
      onClick={() => props.onSelect(commit.sha)}
      onContextMenu={
        props.onContextMenu ? (event) => props.onContextMenu?.(commit, event) : undefined
      }
      aria-pressed={props.selected}
      title={commit.subject}
      style={rowStyle(props.columnWidth, width)}
      className={cn(
        COMMIT_ROW_CLASS_NAME,
        props.selected ? "bg-sidebar-accent" : "hover:bg-sidebar-accent/60",
      )}
    >
      <svg
        width={laneCountWidth}
        height={height}
        viewBox={`0 0 ${laneCountWidth} ${height}`}
        className="shrink-0"
        aria-hidden="true"
      >
        {row.convergingLanes.map((lane) => (
          <path
            key={`incoming-${lane}`}
            d={buildCurve(lane, row.lane, 0, mid, laneWidth)}
            stroke={gitGraphLaneColor(row.inputLanes[lane]?.color ?? lane)}
            strokeWidth={2}
            fill="none"
          />
        ))}
        {row.parentLanes.map((lane) => (
          <path
            key={`parent-${lane}`}
            d={buildCurve(row.lane, lane, mid, height, laneWidth)}
            // The edge into a merged branch carries that branch's colour, so a merge does
            // not paint the outgoing side with the first parent's hue.
            stroke={gitGraphLaneColor(row.outputLanes[lane]?.color ?? lane)}
            strokeWidth={2}
            fill="none"
          />
        ))}
        {/* Lanes are drawn after the merge edges: a lane that continues through the row
            covers a crossing edge for its own width, so the two lines read as an
            underpass instead of one colour painting over the other. */}
        {row.passthrough.map((edge) => (
          <path
            key={`through-${edge.input}`}
            d={buildLaneShiftPath(edge.input, edge.output, mid, height, laneWidth)}
            stroke={gitGraphLaneColor(row.inputLanes[edge.input]?.color ?? edge.input)}
            strokeWidth={2}
            fill="none"
          />
        ))}
        {row.continuesFromAbove ? (
          <path
            d={`M ${commitX} 0 L ${commitX} ${mid}`}
            stroke={color}
            strokeWidth={2}
            fill="none"
          />
        ) : props.workingTreeAbove ? (
          <path
            data-git-working-tree-link=""
            d={`M ${commitX} 0 L ${commitX} ${mid}`}
            stroke={color}
            strokeWidth={2}
            strokeDasharray={WORKING_TREE_DASH}
            fill="none"
          />
        ) : null}
        {row.continuesBelow ? (
          <path
            d={`M ${commitX} ${mid} L ${commitX} ${height}`}
            stroke={color}
            strokeWidth={2}
            fill="none"
          />
        ) : null}
        <circle
          data-git-graph-dot={commit.sha}
          cx={commitX}
          cy={mid}
          r={isCheckedOut ? 4.6 : 3.4}
          fill={isCheckedOut ? "var(--color-background)" : color}
          stroke={isCheckedOut ? color : "none"}
          strokeWidth={isCheckedOut ? 2 : 0}
        />
        {isJunction && !isCheckedOut ? (
          <circle
            data-git-graph-dot-center={commit.sha}
            cx={commitX}
            cy={mid}
            r={1.6}
            fill="black"
          />
        ) : null}
      </svg>
      <CommitRowSummary
        commit={commit}
        authorLabel={props.authorLabel}
        timeLabel={props.timeLabel}
        dateTimeLabel={props.dateTimeLabel}
        {...(props.remoteNames ? { remoteNames: props.remoteNames } : {})}
        {...(props.onRefContextMenu ? { onRefContextMenu: props.onRefContextMenu } : {})}
      />
    </button>
  );
});

/** Flat fallback row used while a text filter hides the graph. */
export const GitCommitFlatRow = memo(function GitCommitFlatRow(props: {
  commit: GitHistoryCommit;
  selected: boolean;
  /** Kept so the text filter keeps the same left edge as the graph rows. */
  columnWidth?: number;
  onSelect: (sha: string) => void;
  authorLabel: string;
  timeLabel: string;
  /** Full date and time for the row's hover title. */
  dateTimeLabel: string;
  remoteNames?: readonly string[];
  onRefContextMenu?: (
    commit: GitHistoryCommit,
    ref: GitHistoryCommit["refs"][number],
    event: ReactMouseEvent,
  ) => void;
  onContextMenu?: (commit: GitHistoryCommit, event: ReactMouseEvent) => void;
}) {
  const { commit } = props;
  return (
    <button
      type="button"
      onClick={() => props.onSelect(commit.sha)}
      onContextMenu={
        props.onContextMenu ? (event) => props.onContextMenu?.(commit, event) : undefined
      }
      aria-pressed={props.selected}
      title={commit.subject}
      style={{ height: GIT_GRAPH_ROW_HEIGHT }}
      className={cn(
        COMMIT_ROW_CLASS_NAME,
        props.selected ? "bg-sidebar-accent" : "hover:bg-sidebar-accent/60",
      )}
    >
      <CommitRowSummary
        commit={commit}
        authorLabel={props.authorLabel}
        timeLabel={props.timeLabel}
        dateTimeLabel={props.dateTimeLabel}
        {...(props.remoteNames ? { remoteNames: props.remoteNames } : {})}
        {...(props.onRefContextMenu ? { onRefContextMenu: props.onRefContextMenu } : {})}
      />
    </button>
  );
});

/**
 * One stash entry above the history: same shape as a working-tree row, with the
 * message as the label and the `stash@{n}` handle on the right. Actions live in the
 * row's context menu, so the row itself is not clickable.
 */
export const GitStashRow = memo(function GitStashRow(props: {
  stash: GitStashEntry;
  selected?: boolean;
  onSelect?: (stash: GitStashEntry) => void;
  onContextMenu?: (event: ReactMouseEvent) => void;
  /** Graph column width, so the text of every row starts at the same place. */
  columnWidth?: number;
}) {
  const gutterWidth = props.columnWidth ?? GIT_GRAPH_LANE_WIDTH;
  return (
    <button
      type="button"
      aria-pressed={props.selected}
      onClick={() => props.onSelect?.(props.stash)}
      onContextMenu={props.onContextMenu}
      title={`${props.stash.stashRef}: ${props.stash.message}`}
      style={rowStyle(props.columnWidth, props.columnWidth ?? GIT_GRAPH_LANE_WIDTH)}
      className={cn(
        COMMIT_ROW_CLASS_NAME,
        "cursor-pointer select-none",
        props.selected ? "bg-sidebar-accent" : "hover:bg-sidebar-accent/60",
      )}
    >
      <span
        style={{ width: gutterWidth }}
        className="flex shrink-0 items-center justify-center text-muted-foreground"
      >
        <ArchiveIcon className="size-3.5" aria-hidden="true" />
      </span>
      <span className="min-w-0 flex-1 truncate text-ui text-foreground">{props.stash.message}</span>
      <span className="hidden shrink-0 items-center gap-2 text-ui-xs text-muted-foreground @min-[22rem]:flex">
        <span className="font-mono">{props.stash.stashRef}</span>
      </span>
    </button>
  );
});

/**
 * The one pseudo-commit row for uncommitted work, staged and unstaged together. Its dot is
 * hollow and dashed (nothing is committed yet) and sits on the checked-out commit's lane;
 * when that commit is the next row, a dashed line joins them. Staging happens in the
 * detail, which switches between the two scopes.
 */
export const GitWorkingTreeRow = memo(function GitWorkingTreeRow(props: {
  label: string;
  /** "2 staged · 1 unstaged": what the row holds, in one muted line after the label. */
  summary: string;
  additions: number;
  deletions: number;
  selected: boolean;
  onSelect: () => void;
  onContextMenu?: (event: ReactMouseEvent) => void;
  /** Graph column width, so the text of every row starts at the same place. */
  columnWidth?: number;
  /** Lane and colour of the checked-out commit; the dot sits on the first lane without one. */
  headLane: { lane: number; color: number } | null;
  /** The checked-out commit follows below (with at most a day label between). */
  linkedToHead: boolean;
}) {
  const height = GIT_GRAPH_ROW_HEIGHT;
  const mid = height / 2;
  const lane = props.headLane?.lane ?? 0;
  const color = gitGraphLaneColor(props.headLane?.color ?? 0);
  const svgWidth = gitGraphLaneWidth(lane + 1);
  const x = laneCenter(lane, GIT_GRAPH_LANE_WIDTH);
  return (
    <button
      type="button"
      onClick={props.onSelect}
      onContextMenu={props.onContextMenu}
      aria-pressed={props.selected}
      title={props.label}
      style={rowStyle(props.columnWidth, svgWidth)}
      className={cn(
        COMMIT_ROW_CLASS_NAME,
        // The working-tree row acts like a button; commit rows are a long list, where a
        // pointer cursor on every row reads as noise.
        "cursor-pointer",
        props.selected ? "bg-sidebar-accent" : "hover:bg-sidebar-accent/60",
      )}
    >
      <svg
        width={svgWidth}
        height={height}
        viewBox={`0 0 ${svgWidth} ${height}`}
        className="shrink-0"
        aria-hidden="true"
      >
        {props.linkedToHead ? (
          <path
            data-git-working-tree-link=""
            d={`M ${x} ${mid + 4.6} L ${x} ${height}`}
            stroke={color}
            strokeWidth={2}
            strokeDasharray={WORKING_TREE_DASH}
            fill="none"
          />
        ) : null}
        <circle
          data-git-working-tree-dot=""
          cx={x}
          cy={mid}
          r={4.2}
          fill="var(--color-background)"
          stroke={color}
          strokeWidth={1.5}
          strokeDasharray="2.4 1.8"
        />
      </svg>
      <span className="min-w-0 flex-1 truncate text-ui">
        <span className="font-medium text-foreground">{props.label}</span>
        <span className="text-ui-xs text-muted-foreground">{`  ${props.summary}`}</span>
      </span>
      <DiffStat
        additions={props.additions}
        deletions={props.deletions}
        className="shrink-0 text-ui-xs"
      />
    </button>
  );
});

/**
 * The label between two days of commits. The lanes that cross from the day above into the
 * day below are drawn straight through it, so the graph never breaks at a day boundary.
 */
export const GitDayHeaderRow = memo(function GitDayHeaderRow(props: {
  label: string;
  /** Lanes leaving the last commit above (`outputLanes`); empty above the first commit. */
  lanes: ReadonlyArray<GitGraphLane>;
  /** Graph column width, so the label starts where the commit subjects do. */
  columnWidth?: number;
  /** The working-tree row is above and the checked-out commit below: keep their dashed link. */
  workingTreeLink?: { lane: number; color: number } | null;
  /** A text filter shows flat rows with no graph; the label then starts at the row edge. */
  flat?: boolean;
}) {
  const height = GIT_HISTORY_DAY_ROW_HEIGHT;
  const laneWidth = GIT_GRAPH_LANE_WIDTH;
  const link = props.workingTreeLink ?? null;
  const laneCount = Math.max(props.lanes.length, link ? link.lane + 1 : 0, 1);
  const svgWidth = gitGraphLaneWidth(laneCount);
  return (
    <div
      role="presentation"
      data-git-day-header={props.label}
      style={{
        ...rowStyle(props.columnWidth, gitGraphSvgWidth(laneCount)),
        height,
      }}
      className="flex w-full min-w-0 items-end gap-2 overflow-hidden py-0 pr-2 pl-1"
    >
      {props.flat ? null : (
        <svg
          width={svgWidth}
          height={height}
          viewBox={`0 0 ${svgWidth} ${height}`}
          className="shrink-0"
          aria-hidden="true"
        >
          {props.lanes
            .map((lane, column) => ({ x: laneCenter(column, laneWidth), color: lane.color }))
            .map((segment) => (
              <path
                key={`day-lane-${segment.x}`}
                d={`M ${segment.x} 0 L ${segment.x} ${height}`}
                stroke={gitGraphLaneColor(segment.color)}
                strokeWidth={2}
                fill="none"
              />
            ))}
          {link ? (
            <path
              data-git-working-tree-link=""
              d={`M ${laneCenter(link.lane, laneWidth)} 0 L ${laneCenter(link.lane, laneWidth)} ${height}`}
              stroke={gitGraphLaneColor(link.color)}
              strokeWidth={2}
              strokeDasharray={WORKING_TREE_DASH}
              fill="none"
            />
          ) : null}
        </svg>
      )}
      <span className="min-w-0 truncate pb-1 text-ui-2xs font-medium tracking-wide text-muted-foreground uppercase">
        {props.label}
      </span>
    </div>
  );
});
