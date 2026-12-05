// FILE: gitGraphLayout.ts
// Purpose: Pure lane layout for the commit-history graph, using VS Code's carried
//          swimlane model (microsoft/vscode `scmHistory.ts`). One array of lanes is
//          carried down the walk: each row clones the previous row's output as its
//          input, reuses the commit's own lane in place for its first parent, copies
//          every other lane through, and inserts a new lane beside the dot for each
//          further parent, pushing the lanes to its right outward. A parent that already
//          has an adjacent waiting lane reuses it instead of opening a duplicate, so two
//          branches meeting at one commit stay on neighbouring lanes and never have to
//          converge across unrelated lanes later.
//          A commit that matches no lane keeps every input lane and appends its
//          parents at the end. A root frees only its own lane; the lanes still
//          waiting for other branches keep running. Lanes are never reassigned to
//          another branch and there is no deduplication of branches, only of parent
//          lanes.
// Layer: Git history UI helpers
//
// Documented deviation from the model: a parent that already appeared higher in the walk
// (a rebase or clock skew orders commits that way) gets no lane, because a lane can only
// run downward and nothing can draw a line up to a row that has already passed. VS Code
// would append a lane that never resolves. A parent that is merely not loaded yet keeps its
// lane in the model; the list simply ends and the next page continues it.

import { GIT_GRAPH_LANE_COLOR_COUNT } from "./gitBranchColors";

/** Lane geometry shared by the layout and the renderer. */
export const GIT_GRAPH_ROW_HEIGHT = 32;
export const GIT_GRAPH_LANE_WIDTH = 12;

export interface GitGraphCommitInput {
  readonly sha: string;
  readonly parents: ReadonlyArray<string>;
}

/** One swimlane: the commit id it is waiting for and its palette colour index. */
export interface GitGraphLane {
  readonly id: string;
  readonly color: number;
}

/** A lane that crosses the row from one input column to an output column. */
export interface GitGraphPassthrough {
  readonly input: number;
  readonly output: number;
}

export interface GitGraphRow {
  readonly sha: string;
  /** Column the commit dot occupies: its own lane, or a fresh column past the input lanes. */
  readonly lane: number;
  /** Colour index of the dot. */
  readonly color: number;
  /** Lanes entering the row, a clone of the previous row's output. */
  readonly inputLanes: ReadonlyArray<GitGraphLane>;
  /** Lanes leaving the row. */
  readonly outputLanes: ReadonlyArray<GitGraphLane>;
  /** True when an input lane was already waiting for this commit (draw a line above the dot). */
  readonly continuesFromAbove: boolean;
  /** True when a lane leaves the dot downward, i.e. the commit has a parent with a lane. */
  readonly continuesBelow: boolean;
  /** Other input lanes waiting for this commit; each curves into the dot. */
  readonly convergingLanes: ReadonlyArray<number>;
  /** Input-to-output lane connections drawn across the row; a straight vertical when equal. */
  readonly passthrough: ReadonlyArray<GitGraphPassthrough>;
  /** Output lanes opened for the commit's further parents; each curves out of the dot. */
  readonly parentLanes: ReadonlyArray<number>;
  /** Output lane the first parent uses, or null when it has no lane in this row. */
  readonly firstParentLane: number | null;
  /** Columns the row draws. */
  readonly laneCount: number;
}

export interface GitGraphLayout {
  readonly rows: ReadonlyArray<GitGraphRow>;
  /** Widest row, in columns; the list reserves this gutter for every row. */
  readonly laneCount: number;
}

/** Fresh colour for an appended parent, rotating through the shared lane palette. */
function makeColorAllocator(): () => number {
  let colorIndex = -1;
  return () => {
    colorIndex = (colorIndex + 1) % GIT_GRAPH_LANE_COLOR_COUNT;
    return colorIndex;
  };
}

/**
 * Lay out a commit graph in topological order (every parent appears after its children,
 * as `git log --topo-order` guarantees). The lane array is carried row to row; it only
 * grows when a commit opens a new lane for a parent and only empties at a commit with
 * no parents.
 */
export function layoutGitGraph(commits: ReadonlyArray<GitGraphCommitInput>): GitGraphLayout {
  const positionBySha = new Map(commits.map((commit, position) => [commit.sha, position]));
  const nextColor = makeColorAllocator();
  let lanes: ReadonlyArray<GitGraphLane> = [];
  const rows: GitGraphRow[] = [];
  let laneCount = 0;

  /**
   * A lane can only run downward, so a parent that already appeared higher in the walk
   * gets none. A parent that is not loaded yet keeps its lane: it sits in a page the reader
   * has not opened, and loading that page continues the lane where it stops.
   */
  const hasLane = (parentSha: string, position: number): boolean => {
    const parentPosition = positionBySha.get(parentSha);
    return parentPosition === undefined || parentPosition > position;
  };

  commits.forEach((commit, position) => {
    const inputLanes = lanes.map((lane) => ({ id: lane.id, color: lane.color }));
    const match = inputLanes.findIndex((lane) => lane.id === commit.sha);
    const lane = match >= 0 ? match : inputLanes.length;

    const outputLanes: GitGraphLane[] = [];
    const convergingLanes: number[] = [];
    const passthrough: Array<{ input: number; output: number }> = [];
    const parentLanes: number[] = [];
    const outputIndexByInput = new Map<number, number>();
    let continuesBelow = false;
    let firstParentHandled = false;
    let firstParentLane: number | null = null;
    const existingParentInputs: number[] = [];

    // Lanes waiting for this commit beyond the dot lane still curve into the dot, even at a
    // root, so this runs whatever the commit's parents are.
    inputLanes.forEach((node, index) => {
      if (node.id === commit.sha && index !== lane) convergingLanes.push(index);
    });

    /**
     * A lane immediately beside the dot that already waits for `id`. Reusing only an
     * adjacent lane keeps a branch and its merge target on neighbouring columns without
     * routing the merge edge across unrelated lanes; a farther lane would make the edge
     * itself the crossing, so those parents still open their own lane.
     */
    const adjacentLaneWaitingFor = (id: string): number => {
      const before = lane - 1;
      if (before >= 0 && inputLanes[before]?.id === id) return before;
      const after = lane + 1;
      if (after < inputLanes.length && inputLanes[after]?.id === id) return after;
      return -1;
    };

    const firstParent = commit.parents[0];
    const existingFirstParent = firstParent ? adjacentLaneWaitingFor(firstParent) : -1;

    inputLanes.forEach((node, index) => {
      if (node.id === commit.sha) {
        // The commit's own lane is reused in place for its first parent, keeping its
        // colour, unless a lane already waits for that parent farther along.
        if (index === lane && !firstParentHandled && firstParent !== undefined) {
          if (existingFirstParent >= 0) {
            firstParentHandled = true;
          } else if (hasLane(firstParent, position)) {
            outputLanes.push({ id: firstParent, color: node.color });
            outputIndexByInput.set(index, outputLanes.length - 1);
            firstParentLane = outputLanes.length - 1;
            continuesBelow = true;
            firstParentHandled = true;
          }
        }
        return;
      }
      const output = outputLanes.length;
      outputLanes.push({ id: node.id, color: node.color });
      passthrough.push({ input: index, output });
      outputIndexByInput.set(index, output);
    });

    if (commit.parents.length > 0) {
      // A first parent that already waits on an input lane was copied above; the merge
      // edge from this dot targets that lane instead of a duplicate below it.
      if (existingFirstParent >= 0) existingParentInputs.push(existingFirstParent);

      // Further parents reuse an existing lane first. Otherwise they open a lane directly
      // beside the dot and push the lanes to its right outward; appending at the end would
      // draw the merge edge across every lane in between.
      for (let index = firstParentHandled ? 1 : 0; index < commit.parents.length; index += 1) {
        const parent = commit.parents[index]!;
        const existing = adjacentLaneWaitingFor(parent);
        if (existing >= 0) {
          existingParentInputs.push(existing);
          continue;
        }
        if (!hasLane(parent, position)) continue;
        if (continuesBelow) {
          const output = lane + 1 + parentLanes.length;
          outputLanes.splice(output, 0, { id: parent, color: nextColor() });
          for (const edge of passthrough) {
            if (edge.output >= output) edge.output += 1;
          }
          for (const [input, mapped] of outputIndexByInput) {
            if (mapped >= output) outputIndexByInput.set(input, mapped + 1);
          }
          parentLanes.push(output);
        } else {
          // A tip, or a commit whose first parent already appeared above, has no column of
          // its own in the output; its parents still append at the end.
          const output = outputLanes.length;
          outputLanes.push({ id: parent, color: nextColor() });
          if (index === 0) firstParentLane = output;
          if (output === lane) continuesBelow = true;
          else parentLanes.push(output);
        }
      }

      for (const inputIndex of existingParentInputs) {
        const output = outputIndexByInput.get(inputIndex);
        if (output === undefined) continue;
        if (inputIndex === existingFirstParent) firstParentLane = output;
        if (parentLanes.includes(output)) continue;
        parentLanes.push(output);
      }
      parentLanes.sort((left, right) => left - right);
    }

    const color = inputLanes[lane]?.color ?? outputLanes[lane]?.color ?? 0;
    const rowColumns = Math.max(inputLanes.length, outputLanes.length, lane + 1, 1);
    laneCount = Math.max(laneCount, rowColumns);

    rows.push({
      sha: commit.sha,
      lane,
      color,
      inputLanes,
      outputLanes,
      continuesFromAbove: match >= 0,
      continuesBelow,
      convergingLanes,
      passthrough,
      parentLanes,
      firstParentLane,
      laneCount: rowColumns,
    });

    lanes = outputLanes;
  });

  return { rows, laneCount };
}
