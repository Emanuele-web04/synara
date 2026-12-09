import { describe, expect, it } from "vitest";

import { defaultDesktopAppIconForFlavor } from "../../appSettings";
import { desktopAppIconsForPlatform } from "./AppIconPicker";

describe("desktop app icon availability", () => {
  it("offers the dark icon on macOS", () => {
    expect(desktopAppIconsForPlatform("MacIntel")).toEqual(["default", "icon", "dark"]);
    expect(desktopAppIconsForPlatform("MacIntel", "production")).toEqual([
      "default",
      "icon",
      "dark",
    ]);
    expect(desktopAppIconsForPlatform("MacIntel", "unknown")).toEqual(["default", "icon", "dark"]);
  });

  it("hides the unsupported dark icon off macOS", () => {
    expect(desktopAppIconsForPlatform("Win32")).toEqual(["default", "icon"]);
    expect(desktopAppIconsForPlatform("Linux x86_64")).toEqual(["default", "icon"]);
  });

  it("adds the beta icon only for the beta flavor", () => {
    expect(desktopAppIconsForPlatform("MacIntel", "beta")).toEqual([
      "default",
      "icon",
      "dark",
      "beta",
    ]);
    expect(desktopAppIconsForPlatform("Win32", "beta")).toEqual(["default", "icon", "beta"]);
    expect(desktopAppIconsForPlatform("Linux x86_64", "beta")).toEqual(["default", "icon", "beta"]);
  });
});

describe("desktop app icon flavor default", () => {
  it("defaults beta to the beta icon, Stable macOS to dark, and other platforms to default", () => {
    expect(defaultDesktopAppIconForFlavor("beta", "MacIntel")).toBe("beta");
    expect(defaultDesktopAppIconForFlavor("beta", "Win32")).toBe("beta");
    expect(defaultDesktopAppIconForFlavor("production", "MacIntel")).toBe("dark");
    for (const flavor of ["unknown", "canary", "development", "cua", "remote"] as const) {
      expect(defaultDesktopAppIconForFlavor(flavor, "MacIntel")).toBe("default");
    }
    expect(defaultDesktopAppIconForFlavor("production", "Win32")).toBe("default");
    expect(defaultDesktopAppIconForFlavor("production", "Linux x86_64")).toBe("default");
  });
});
