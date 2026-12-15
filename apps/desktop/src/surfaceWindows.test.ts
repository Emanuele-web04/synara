import { surfaceFrameName } from "@synara/shared/surfaces";
import { describe, expect, it } from "vitest";

import {
  childWindowKindFor,
  resolveSurfaceZoomShortcut,
  SurfaceWindows,
  type ChildWindowKind,
} from "./surfaceWindows";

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
    onGone: () => undefined,
    appLeaving: () => false,
  });
  const kinds = [panel, surfaces];

  it("gives each renderer-drawn window to the kind that owns its name", () => {
    expect(surfaces.prepare("s-abc", true)).toBe(true);
    expect(childWindowKindFor(kinds, "about:blank", "synara-point-ask:r1")).toBe(panel);
    expect(childWindowKindFor(kinds, "about:blank", surfaceFrameName("s-abc"))).toBe(surfaces);
    expect(childWindowKindFor(kinds, "about:blank", surfaceFrameName("s-abc", "k3x9"))).toBe(
      surfaces,
    );
  });

  it("refuses unknown names and anything but the blank page", () => {
    expect(childWindowKindFor(kinds, "about:blank", "synara-point-ask:other")).toBeNull();
    expect(childWindowKindFor(kinds, "about:blank", "synara-surface:../etc")).toBeNull();
    expect(childWindowKindFor(kinds, "about:blank", "synara-surface:s-abc~Bad!")).toBeNull();
    // A surface the renderer never registered.
    expect(childWindowKindFor(kinds, "about:blank", surfaceFrameName("s-other"))).toBeNull();
    expect(surfaces.prepare("../etc", true)).toBe(false);
    expect(childWindowKindFor(kinds, "about:blank", "")).toBeNull();
    expect(childWindowKindFor(kinds, "https://example.com", surfaceFrameName("s-abc"))).toBeNull();
  });
});

describe("resolveSurfaceZoomShortcut", () => {
  const key = (key: string, mods: { meta?: boolean; control?: boolean; alt?: boolean }) => ({
    type: "keyDown" as const,
    key,
    code: "",
    meta: mods.meta ?? false,
    control: mods.control ?? false,
    alt: mods.alt ?? false,
  });

  it("zooms the surface with the platform's modifier on every platform", () => {
    expect(resolveSurfaceZoomShortcut("darwin", key("=", { meta: true }))).toBe("zoomIn");
    expect(resolveSurfaceZoomShortcut("win32", key("-", { control: true }))).toBe("zoomOut");
    expect(resolveSurfaceZoomShortcut("linux", key("0", { control: true }))).toBe("resetZoom");
    expect(resolveSurfaceZoomShortcut("darwin", key("=", { control: true }))).toBeNull();
    expect(resolveSurfaceZoomShortcut("darwin", key("=", { meta: true, alt: true }))).toBeNull();
  });
});
