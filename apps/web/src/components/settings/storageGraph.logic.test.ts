import type { ServerStorageWorktree, ServerStorageWorktreeStatus } from "@synara/contracts";
import { describe, expect, it } from "vitest";

import {
  groupStep,
  layoutFocusedStorage,
  projectStep,
  reachableSteps,
  worktreesInFocus,
} from "./storageFocus.logic";
import {
  formatInStorageUnit,
  layoutStorageCategories,
  layoutStorageGraph,
  STORAGE_GRAPH_HEIGHT,
  STORAGE_GRAPH_HUB_HEIGHT,
  STORAGE_GRAPH_MIN_WIDTH,
  STORAGE_GRAPH_PATH_BAR,
  type StorageGraphLayout,
  storageRingTicks,
  storageTone,
  storageUnit,
} from "./storageGraph.logic";

const GIGABYTE = 1024 ** 3;
const STATUSES: ReadonlyArray<ServerStorageWorktreeStatus | null> = [
  "safe",
  "safe",
  "in-use",
  "recent",
  "uncommitted-changes",
  null,
];

const worktrees = (project: string, count: number): ServerStorageWorktree[] =>
  Array.from({ length: count }, (_, index) => ({
    path: `/worktrees/${project}-${index}/${project}`,
    workspaceRoot: `/repos/${project}`,
    project,
    name: `${project}-${index}`,
    bytes: Math.round((((index * 37) % 101) / 101) ** 4 * 5 * GIGABYTE),
    status: STATUSES[index % STATUSES.length]!,
  }));

const layout = (
  entries: ReadonlyArray<ServerStorageWorktree>,
  { width = 976, running = [] as ReadonlyArray<string> } = {},
) => {
  const result = layoutStorageGraph({
    worktrees: entries,
    runningPaths: new Set(running),
    width,
    height: STORAGE_GRAPH_HEIGHT,
  });
  if (result === null) throw new Error("The graph did not fit.");
  return result;
};

const shapes = ({ core, hubs, bubbles }: StorageGraphLayout) => [
  {
    left: core.x - core.radius,
    right: core.x + core.radius,
    top: core.y - core.radius,
    bottom: core.y + core.radius,
  },
  ...hubs.map((hub) => ({
    left: hub.x - hub.width / 2,
    right: hub.x + hub.width / 2,
    top: hub.y - STORAGE_GRAPH_HUB_HEIGHT / 2,
    bottom: hub.y + STORAGE_GRAPH_HUB_HEIGHT / 2,
  })),
  ...bubbles.map((bubble) => ({
    left: bubble.x - Math.max(bubble.radius, bubble.labelWidth / 2),
    right: bubble.x + Math.max(bubble.radius, bubble.labelWidth / 2),
    top: bubble.y - bubble.radius - (bubble.labelAbove ? 20 : 0),
    bottom: bubble.y + bubble.radius + (bubble.labelAbove ? 0 : 20),
  })),
];

const collisions = (result: StorageGraphLayout) => {
  const boxes = shapes(result);
  return boxes.flatMap((box, index) =>
    boxes
      .slice(index + 1)
      .filter(
        (other) =>
          box.left < other.right &&
          other.left < box.right &&
          box.top < other.bottom &&
          other.top < box.bottom,
      ),
  );
};

const crowded = [
  ...worktrees("acme", 130),
  ...worktrees("storefront", 35),
  ...worktrees("mobile", 20),
  ...worktrees("docs", 12),
];

describe("storage graph layout", () => {
  it.each([
    ["197 worktrees in four projects", crowded],
    ["one project", worktrees("acme", 60)],
    ["nine projects", Array.from({ length: 9 }, (_, i) => worktrees(`project-${i}`, i + 1)).flat()],
    ["a single worktree", worktrees("acme", 1)],
  ])("keeps everything on the canvas without overlaps: %s", (_, entries) => {
    for (const width of [STORAGE_GRAPH_MIN_WIDTH, 820, 976]) {
      const result = layout(entries, { width });
      expect(collisions(result)).toEqual([]);
      for (const shape of shapes(result)) {
        expect(shape.left).toBeGreaterThanOrEqual(0);
        expect(shape.right).toBeLessThanOrEqual(width);
        expect(shape.top).toBeGreaterThanOrEqual(0);
        expect(shape.bottom).toBeLessThanOrEqual(STORAGE_GRAPH_HEIGHT);
      }
    }
  });

  it("accounts for every worktree exactly once", () => {
    const shown = layout(crowded).bubbles.flatMap((bubble) => bubble.worktrees);
    expect(shown.map((worktree) => worktree.path).toSorted()).toEqual(
      crowded.map((worktree) => worktree.path).toSorted(),
    );
  });

  it("never colors a bubble safe when it holds a worktree that is not", () => {
    const safeBubbles = layout(crowded).bubbles.filter((bubble) => bubble.tone === "safe");
    expect(safeBubbles.length).toBeGreaterThan(0);
    expect(
      safeBubbles.flatMap((bubble) => bubble.worktrees).every(({ status }) => status === "safe"),
    ).toBe(true);
  });

  it("gives running worktrees their own bubble even when they are small", () => {
    const smallest = crowded
      .filter((worktree) => worktree.project === "acme")
      .toSorted((left, right) => left.bytes! - right.bytes!)
      .slice(0, 3)
      .map((worktree) => worktree.path);
    const running = layout(crowded, { running: smallest }).bubbles.filter(
      (bubble) => bubble.tone === "running",
    );
    expect(running.map((bubble) => bubble.id).toSorted()).toEqual(smallest.toSorted());
  });

  it("draws larger worktrees larger", () => {
    const [large, small] = [4, 1].map((gigabytes) => ({
      ...worktrees(`size-${gigabytes}`, 1)[0]!,
      workspaceRoot: "/repos/acme",
      bytes: gigabytes * GIGABYTE,
    }));
    const { bubbles } = layout([large!, small!]);
    const radiusOf = (path: string) => bubbles.find((bubble) => bubble.id === path)!.radius;
    expect(radiusOf(large!.path) / radiusOf(small!.path)).toBeCloseTo(2);
  });

  it("keeps projects in place while sizes arrive", () => {
    const unmeasured = crowded.map((worktree) => ({ ...worktree, bytes: null, status: null }));
    const half = crowded.map((worktree, index) => (index % 2 ? worktree : unmeasured[index]!));
    const places = (entries: ReadonlyArray<ServerStorageWorktree>) =>
      layout(entries).hubs.map(({ id, x, y }) => ({ id, x, y }));
    expect(places(half)).toEqual(places(unmeasured));
    expect(places(crowded)).toEqual(places(unmeasured));
  });
});

const zoomInto = (
  entries: ReadonlyArray<ServerStorageWorktree>,
  { width = 976, running = [] as ReadonlyArray<string> } = {},
) => {
  const result = layoutFocusedStorage(
    { worktrees: entries, runningPaths: new Set(running), width, height: STORAGE_GRAPH_HEIGHT },
    { kind: "project", id: "acme", projects: ["acme"], roots: ["/repos/acme"] },
  );
  if (result === null) throw new Error("The zoomed graph did not fit.");
  return result;
};

type Circle = { readonly x: number; readonly y: number; readonly radius: number };
type Rect = {
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly bottom: number;
};

const circlesTouch = (one: Circle, other: Circle) =>
  Math.hypot(one.x - other.x, one.y - other.y) < one.radius + other.radius;

const circleTouchesRect = ({ x, y, radius }: Circle, rect: Rect) =>
  Math.hypot(
    x - Math.min(Math.max(x, rect.left), rect.right),
    y - Math.min(Math.max(y, rect.top), rect.bottom),
  ) < radius;

const rectsTouch = (one: Rect, other: Rect) =>
  one.left < other.right &&
  other.left < one.right &&
  one.top < other.bottom &&
  other.top < one.bottom;

const pairs = <T>(items: ReadonlyArray<T>) =>
  items.flatMap((item, index) => items.slice(index + 1).map((other) => [item, other] as const));

const zoomedCollisions = ({ core, bubbles }: Pick<StorageGraphLayout, "core" | "bubbles">) => {
  const circles: Circle[] = [core, ...bubbles];
  const pathBar = {
    left: 0,
    right: STORAGE_GRAPH_PATH_BAR.width,
    top: 0,
    bottom: STORAGE_GRAPH_PATH_BAR.height,
  };
  const labels = bubbles
    .filter((bubble) => bubble.labelled)
    .map((bubble) => {
      const middle = bubble.y + (bubble.labelAbove ? -1 : 1) * (bubble.radius + 12);
      return {
        left: bubble.x - bubble.labelWidth / 2,
        right: bubble.x + bubble.labelWidth / 2,
        top: middle - 8,
        bottom: middle + 8,
      };
    });
  return [
    ...pairs(circles).filter(([one, other]) => circlesTouch(one, other)),
    ...pairs([pathBar, ...labels]).filter(([one, other]) => rectsTouch(one, other)),
    ...circles.flatMap((circle) =>
      [pathBar, ...labels]
        .filter((rect) => circleTouchesRect(circle, rect))
        .map((rect) => [circle, rect] as const),
    ),
  ];
};

const outsideCanvas = (bubbles: ReadonlyArray<Circle>, width: number) =>
  bubbles.filter(
    ({ x, y, radius }) =>
      x < radius || y < radius || x + radius > width || y + radius > STORAGE_GRAPH_HEIGHT,
  );

describe("zoomed storage graph", () => {
  it.each([1, 18, 19, 45, 130, 400])("shows %i worktrees without overlaps", (count) => {
    const entries = worktrees("acme", count);
    for (const width of [STORAGE_GRAPH_MIN_WIDTH, 976]) {
      const result = zoomInto(entries, { width });
      expect(zoomedCollisions(result)).toEqual([]);
      expect(outsideCanvas(result.bubbles, width)).toEqual([]);
      expect(
        result.bubbles.flatMap((bubble) => bubble.worktrees.map(({ path }) => path)).toSorted(),
      ).toEqual(entries.map(({ path }) => path).toSorted());
    }
  });

  it("gives each of 130 worktrees its own bubble and names the small ones that are running", () => {
    const entries = worktrees("acme", 130);
    const running = entries
      .toSorted((left, right) => left.bytes! - right.bytes!)
      .slice(0, 2)
      .map(({ path }) => path);
    const { bubbles } = zoomInto(entries, { running });
    expect(bubbles).toHaveLength(130);
    expect(
      bubbles.filter((bubble) => bubble.tone === "running" && bubble.labelled).map(({ id }) => id),
    ).toEqual(expect.arrayContaining(running));
  });

  it("leads back to what is left once a cleanup empties the group or the project", () => {
    const { hubs, bubbles } = layout(crowded);
    const hub = hubs.find(({ projects }) => projects.includes("acme"))!;
    const group = bubbles.find(
      (bubble) => bubble.hubId === hub.id && bubble.tone === "safe" && bubble.worktrees.length > 1,
    )!;
    const steps = [projectStep(hub), groupStep(group)];
    const inGroup = new Set(worktreesInFocus(crowded, steps[1]!.focus));
    expect(inGroup).toEqual(new Set(group.worktrees));

    const withoutGroup = crowded.filter((worktree) => !inGroup.has(worktree));
    const withoutProject = crowded.filter(({ project }) => project !== "acme");
    expect(reachableSteps(steps, crowded)).toEqual(steps);
    expect(reachableSteps(steps, withoutGroup)).toEqual([steps[0]]);
    expect(reachableSteps(steps, withoutProject)).toEqual([]);
  });

  it("fits every kind of other file", () => {
    const categories = (
      [
        "database",
        "database-backups",
        "accounts",
        "attachments",
        "snapshots",
        "logs",
        "other",
      ] as const
    ).map((id, index) => ({ id, bytes: 10 ** index }));
    for (const width of [STORAGE_GRAPH_MIN_WIDTH, 976]) {
      const result = layoutStorageCategories(
        { width, height: STORAGE_GRAPH_HEIGHT, zoomed: true },
        categories,
      )!;
      expect(result.bubbles.map(({ id }) => id).toSorted()).toEqual(
        categories.map(({ id }) => id).toSorted(),
      );
      expect(outsideCanvas(result.bubbles, width)).toEqual([]);
      expect(
        pairs([result.core, ...result.bubbles]).filter(([one, other]) => circlesTouch(one, other)),
      ).toEqual([]);
    }
  });
});

describe("storage graph presentation", () => {
  it("shows a live chat over any disk status", () => {
    const [worktree] = worktrees("acme", 1);
    expect(storageTone(worktree!, new Set([worktree!.path]))).toBe("running");
    expect(storageTone(worktree!, new Set())).toBe("safe");
  });

  it("fills the whole ring and keeps small shares visible", () => {
    const ticks = storageRingTicks(
      new Map([
        ["safe", 900],
        ["running", 1],
        ["files", 99],
      ]),
      60,
    );
    expect(ticks).toHaveLength(60);
    expect(ticks.filter((tone) => tone === "running")).toHaveLength(1);
    expect(storageRingTicks(new Map(), 60)).toHaveLength(60);
  });

  it("uses one unit for every number", () => {
    expect(storageUnit(80 * GIGABYTE)).toBe("GB");
    expect(storageUnit(GIGABYTE / 2)).toBe("MB");
    expect(formatInStorageUnit(GIGABYTE / 4, "GB")).toBe("0.3");
    expect(formatInStorageUnit(GIGABYTE / 100, "GB")).toBe("<0.1");
    expect(formatInStorageUnit(0, "GB")).toBe("0.0");
    expect(formatInStorageUnit(GIGABYTE / 4, "MB")).toBe("256");
  });
});
