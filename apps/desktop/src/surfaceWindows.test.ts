import { surfaceFrameName } from "@synara/shared/surfaces";
import { describe, expect, it } from "vitest";

import { childWindowKindFor, SurfaceWindows, type ChildWindowKind } from "./surfaceWindows";

describe("childWindowKindFor", () => {
  const panel: ChildWindowKind = {
    accepts: (name) => name === "synara-point-ask:r1",
    options: () => ({}),
    attach: () => undefined,
    reloaded: () => undefined,
  };
  const surfaces = new SurfaceWindows({
    workAreas: () => [],
    onZoom: () => undefined,
    onClosedByUser: () => undefined,
    appLeaving: () => false,
  });
  const kinds = [panel, surfaces];

  it("gives each renderer-drawn window to the kind that owns its name", () => {
    expect(childWindowKindFor(kinds, "about:blank", "synara-point-ask:r1")).toBe(panel);
    expect(childWindowKindFor(kinds, "about:blank", surfaceFrameName("s-abc"))).toBe(surfaces);
  });

  it("refuses unknown names and anything but the blank page", () => {
    expect(childWindowKindFor(kinds, "about:blank", "synara-point-ask:other")).toBeNull();
    expect(childWindowKindFor(kinds, "about:blank", "synara-surface:../etc")).toBeNull();
    expect(childWindowKindFor(kinds, "about:blank", "")).toBeNull();
    expect(childWindowKindFor(kinds, "https://example.com", surfaceFrameName("s-abc"))).toBeNull();
  });
});
