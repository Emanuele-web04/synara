import { describe, expect, it } from "vitest";

import { desktopAppIconsForPlatform } from "./AppIconPicker";
import { defaultDesktopAppIconForFlavor } from "../../appSettings";

describe("desktop app icon availability", () => {
  it("offers the dark icon on macOS", () => {
    expect(desktopAppIconsForPlatform("MacIntel")).toEqual(["default", "icon", "dark"]);
  });

  it("hides the unsupported dark icon off macOS", () => {
    expect(desktopAppIconsForPlatform("Win32")).toEqual(["default", "icon"]);
    expect(desktopAppIconsForPlatform("Linux x86_64")).toEqual(["default", "icon"]);
  });
});

describe("desktop app icon flavor default", () => {
  it("defaults Stable macOS to dark and other builds to light", () => {
    expect(defaultDesktopAppIconForFlavor("production", "MacIntel")).toBe("dark");
    for (const flavor of ["unknown", "canary", "development", "cua", "remote"] as const) {
      expect(defaultDesktopAppIconForFlavor(flavor, "MacIntel")).toBe("default");
    }
    expect(defaultDesktopAppIconForFlavor("production", "Win32")).toBe("default");
    expect(defaultDesktopAppIconForFlavor("production", "Linux x86_64")).toBe("default");
  });
});
