// FILE: useDesktopTopBarGutter.test.ts
// Purpose: Covers pure desktop top-bar gutter decision helpers.
// Layer: Hook unit tests
// Depends on: useDesktopTopBarGutter pure helpers and Vitest assertions.

import { describe, expect, it } from "vitest";

import {
  DESKTOP_TOP_BAR_WINDOW_CONTROLS_GUTTER_CLASS,
  resolveDesktopTopBarWindowControlsGutterClassName,
  shouldReserveDesktopTopBarTrafficLightGutter,
  shouldReserveDesktopTopBarWindowControlsGutter,
} from "./useDesktopTopBarGutter";

describe("shouldReserveDesktopTopBarTrafficLightGutter", () => {
  it("never reserves a gutter without window controls at the top-left", () => {
    expect(
      shouldReserveDesktopTopBarTrafficLightGutter({
        isElectron: true,
        hasLeadingWindowControls: false,
        sidebarOpen: false,
        isMobile: false,
      }),
    ).toBe(false);
  });

  it("lets the sidebar provide the gutter when it is open on desktop", () => {
    expect(
      shouldReserveDesktopTopBarTrafficLightGutter({
        isElectron: true,
        hasLeadingWindowControls: true,
        sidebarOpen: true,
        isMobile: false,
      }),
    ).toBe(false);
  });

  it("reserves a gutter when the sidebar is collapsed on desktop", () => {
    expect(
      shouldReserveDesktopTopBarTrafficLightGutter({
        isElectron: true,
        hasLeadingWindowControls: true,
        sidebarOpen: false,
        isMobile: false,
      }),
    ).toBe(true);
  });

  it("reserves a gutter on mobile because the drawer floats over content", () => {
    for (const sidebarOpen of [true, false]) {
      expect(
        shouldReserveDesktopTopBarTrafficLightGutter({
          isElectron: true,
          hasLeadingWindowControls: true,
          sidebarOpen,
          isMobile: true,
        }),
      ).toBe(true);
    }
  });
});

describe("shouldReserveDesktopTopBarWindowControlsGutter", () => {
  it("never reserves a gutter when the live window still has a native frame", () => {
    expect(
      shouldReserveDesktopTopBarWindowControlsGutter({
        isElectron: true,
        customTitleBarActive: false,
      }),
    ).toBe(false);
  });

  it("reserves a gutter when the frameless custom title bar is active", () => {
    expect(
      shouldReserveDesktopTopBarWindowControlsGutter({
        isElectron: true,
        customTitleBarActive: true,
      }),
    ).toBe(true);
  });
});

describe("resolveDesktopTopBarWindowControlsGutterClassName", () => {
  it("keeps the three-button gutter for the default layout", () => {
    expect(resolveDesktopTopBarWindowControlsGutterClassName(3)).toBe(
      DESKTOP_TOP_BAR_WINDOW_CONTROLS_GUTTER_CLASS,
    );
  });

  it("narrows the gutter to the caption buttons a desktop layout keeps on the right", () => {
    expect(resolveDesktopTopBarWindowControlsGutterClassName(1)).toBe("pr-[46px]! sm:pr-[46px]!");
    expect(resolveDesktopTopBarWindowControlsGutterClassName(2)).toBe("pr-[92px]! sm:pr-[92px]!");
  });

  it("reserves nothing when every caption button sits on the left", () => {
    expect(resolveDesktopTopBarWindowControlsGutterClassName(0)).toBeNull();
  });
});
