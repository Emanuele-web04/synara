import { surfaceFrameName, surfaceIdFromFrameName } from "@synara/shared/surfaces";
import { describe, expect, it } from "vitest";

import {
  MAX_SURFACES,
  openSurface,
  readSavedSurfaces,
  stepSurfaceZoom,
  surfaceContentForLocation,
  surfaceWindowFeatures,
  type Surface,
} from "./surfaces.logic";

describe("surfaces", () => {
  it("pops content out once, restores it from the saved list, and names its window", () => {
    const first = openSurface([], { kind: "thread", threadId: "t1" }, "s-1");
    expect(first.id).toBe("s-1");
    // The same chat again brings back the window that shows it, expanded.
    const collapsed = [{ ...first.surfaces[0]!, collapsed: true }];
    const again = openSurface(collapsed, { kind: "thread", threadId: "t1" }, "s-2");
    expect(again.id).toBe("s-1");
    expect(again.surfaces).toHaveLength(1);
    expect(again.surfaces[0]?.collapsed).toBe(false);

    const saved: Surface = {
      ...again.surfaces[0]!,
      bounds: { x: 40, y: 60, width: 420, height: 640 },
      zoom: 1.25,
      alwaysOnTop: false,
    };
    expect(readSavedSurfaces(JSON.parse(JSON.stringify([saved])))).toEqual([saved]);
    expect(surfaceWindowFeatures(saved.bounds)).toBe("popup,width=420,height=640,left=40,top=60");
    expect(surfaceIdFromFrameName(surfaceFrameName(saved.id))).toBe(saved.id);

    expect(stepSurfaceZoom(1, 1)).toBe(1.1);
    expect(stepSurfaceZoom(1.04, -1)).toBe(1);
    expect(stepSurfaceZoom(1.5, 1)).toBe(1.5);
    expect(stepSurfaceZoom(0.75, 0)).toBe(1);

    expect(surfaceContentForLocation("/thread-1", "")).toEqual({
      kind: "thread",
      threadId: "thread-1",
    });
    expect(surfaceContentForLocation("/mates", "?mate=m1")).toEqual({
      kind: "mates",
      mateId: "m1",
    });
    expect(surfaceContentForLocation("/kanban/p1", "")).toEqual({
      kind: "project",
      projectId: "p1",
    });
    expect(surfaceContentForLocation("/settings", "")).toBeNull();
  });

  it("drops unreadable saved entries instead of the whole list, and stops at the cap", () => {
    const good = { id: "s-ok", content: { kind: "inbox" }, collapsed: true, zoom: 9 };
    const read = readSavedSurfaces([
      good,
      { id: "s-bad-kind", content: { kind: "terminal" } },
      { id: "Not Valid!", content: { kind: "tasks" } },
      { id: "s-ok", content: { kind: "tasks" } },
      { id: "s-bounds", content: { kind: "tasks" }, bounds: { x: 0, y: 0, width: -1, height: 5 } },
      "garbage",
    ]);
    expect(read.map((surface) => surface.id)).toEqual(["s-ok", "s-bounds"]);
    expect(read[0]).toMatchObject({ collapsed: true, zoom: 1.5, alwaysOnTop: true, bounds: null });
    expect(read[1]?.bounds).toBeNull();
    expect(readSavedSurfaces({ surfaces: [] })).toEqual([]);
    expect(surfaceIdFromFrameName("synara-point-ask:abc")).toBeNull();

    let surfaces: readonly Surface[] = [];
    for (let index = 0; index < MAX_SURFACES; index += 1) {
      surfaces = openSurface(
        surfaces,
        { kind: "thread", threadId: `t${index}` },
        `s-${index}`,
      ).surfaces;
    }
    const full = openSurface(surfaces, { kind: "inbox" }, "s-extra");
    expect(full.id).toBeNull();
    expect(full.surfaces).toBe(surfaces);
  });
});
