import { surfaceFrameName, surfaceIdFromFrameName } from "@synara/shared/surfaces";
import { describe, expect, it } from "vitest";

import {
  MAX_SURFACES,
  openSurface,
  readSavedSurfaces,
  stepSurfaceZoom,
  surfaceContentForLocation,
  surfacePath,
  surfaceWindowFeatures,
  type Surface,
} from "./surfaces.logic";

describe("surfaces", () => {
  it("pops a page out once, cascades the next, and restores both from the saved list", () => {
    const chat = surfacePath({ kind: "thread", threadId: "t1" });
    expect(chat).toBe("/t1");
    const first = openSurface([], chat, "s-1");
    expect(first.id).toBe("s-1");
    // The same page again brings back the window that shows it, expanded.
    const collapsed = [{ ...first.surfaces[0]!, collapsed: true }];
    const again = openSurface(collapsed, chat, "s-2");
    expect(again.id).toBe("s-1");
    expect(again.surfaces).toHaveLength(1);
    expect(again.surfaces[0]?.collapsed).toBe(false);

    const placed: Surface = {
      ...again.surfaces[0]!,
      bounds: { x: 100, y: 80, width: 800, height: 520 },
      zoom: 1.25,
      alwaysOnTop: false,
    };
    const next = openSurface([placed], surfacePath({ kind: "inbox" }), "s-3");
    expect(next.surfaces[1]).toMatchObject({
      path: "/inbox",
      bounds: { x: 132, y: 112, width: 800, height: 520 },
    });
    expect(readSavedSurfaces(JSON.parse(JSON.stringify(next.surfaces)))).toEqual(next.surfaces);

    // A new window is wider than tall, like a small screen.
    expect(surfaceWindowFeatures(null)).toBe("popup,width=800,height=520");
    expect(surfaceWindowFeatures(placed.bounds)).toBe("popup,width=800,height=520,left=100,top=80");
    expect(surfaceIdFromFrameName(surfaceFrameName("s-1", "k3x9"))).toBe("s-1");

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
    expect(surfaceContentForLocation("/inbox/chat", "")).toEqual({ kind: "inbox" });
    expect(surfacePath({ kind: "mates", mateId: "m1" })).toBe("/mates?mate=m1");
    expect(surfacePath({ kind: "project", projectId: "p1" })).toBe("/kanban/p1");
    expect(surfaceContentForLocation("/settings", "")).toBeNull();
  });

  it("drops unreadable saved entries instead of the whole list, and stops at the cap", () => {
    const read = readSavedSurfaces([
      { id: "s-ok", path: "/inbox", collapsed: true, zoom: 9 },
      { id: "s-no-path", content: { kind: "tasks" } },
      { id: "s-relative", path: "inbox" },
      { id: "Not Valid!", path: "/tasks" },
      { id: "s-ok", path: "/tasks" },
      { id: "s-bounds", path: "/tasks", bounds: { x: 0, y: 0, width: -1, height: 5 } },
      "garbage",
    ]);
    expect(read.map((surface) => surface.id)).toEqual(["s-ok", "s-bounds"]);
    expect(read[0]).toMatchObject({ collapsed: true, zoom: 1.5, alwaysOnTop: true, bounds: null });
    expect(read[1]?.bounds).toBeNull();
    expect(readSavedSurfaces({ surfaces: [] })).toEqual([]);
    expect(surfaceIdFromFrameName("synara-point-ask:abc")).toBeNull();

    let surfaces: readonly Surface[] = [];
    for (let index = 0; index < MAX_SURFACES; index += 1) {
      surfaces = openSurface(surfaces, `/t${index}`, `s-${index}`).surfaces;
    }
    const full = openSurface(surfaces, "/inbox", "s-extra");
    expect(full.id).toBeNull();
    expect(full.surfaces).toBe(surfaces);
  });
});
