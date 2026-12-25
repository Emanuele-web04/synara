import * as FS from "node:fs";
import * as OS from "node:os";
import * as Path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  desktopAppIconResourceName,
  isDesktopAppIcon,
  isSelectableDesktopAppIcon,
  MAC_DOCK_ICON_SCALE_FACTOR,
  readDesktopAppIconPreference,
  usesMacBundleAppIcon,
  writeDesktopAppIconPreference,
} from "./desktopAppIcon";

const temporaryDirectories: string[] = [];

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    FS.rmSync(directory, { recursive: true, force: true });
  }
});

function temporaryIconPath(): string {
  const directory = FS.mkdtempSync(Path.join(OS.tmpdir(), "synara-app-icon-"));
  temporaryDirectories.push(directory);
  return Path.join(directory, "desktop-app-icon");
}

describe("desktop app icons", () => {
  it("accepts only supported preferences", () => {
    expect(isDesktopAppIcon("default")).toBe(true);
    expect(isDesktopAppIcon("icon")).toBe(true);
    expect(isDesktopAppIcon("dark")).toBe(true);
    expect(isDesktopAppIcon("unknown")).toBe(false);
  });

  it("still decodes the retired Beta icon but never offers it", () => {
    expect(isDesktopAppIcon("beta")).toBe(true);
    expect(isSelectableDesktopAppIcon("beta")).toBe(false);
    for (const icon of ["default", "icon", "dark"]) {
      expect(isSelectableDesktopAppIcon(icon)).toBe(true);
    }
    expect(isSelectableDesktopAppIcon("unknown")).toBe(false);
  });

  it("selects the alternate native asset on every desktop platform", () => {
    expect(
      desktopAppIconResourceName({ icon: "icon", platform: "darwin", isDarkAppearance: false }),
    ).toBe("app-icon-macos.png");
    expect(
      desktopAppIconResourceName({ icon: "icon", platform: "win32", isDarkAppearance: false }),
    ).toBe("app-icon-windows.ico");
    expect(
      desktopAppIconResourceName({ icon: "icon", platform: "linux", isDarkAppearance: false }),
    ).toBe("app-icon-linux.png");
  });

  it("always uses the white PNG for the macOS Light (default) icon", () => {
    expect(
      desktopAppIconResourceName({ icon: "default", platform: "darwin", isDarkAppearance: false }),
    ).toBe("dock-icon.png");
    expect(
      desktopAppIconResourceName({ icon: "default", platform: "darwin", isDarkAppearance: true }),
    ).toBe("dock-icon.png");
  });

  it("always uses the dark artwork when the dark preference is selected", () => {
    expect(
      desktopAppIconResourceName({ icon: "dark", platform: "darwin", isDarkAppearance: false }),
    ).toBe("dock-icon-dark.png");
    expect(
      desktopAppIconResourceName({ icon: "dark", platform: "darwin", isDarkAppearance: true }),
    ).toBe("dock-icon-dark.png");
  });

  it.each(["default", "icon", "dark"] as const)(
    "declares the macOS %s Dock artwork at the system's 512-point icon size",
    (icon) => {
      const name = desktopAppIconResourceName({
        icon,
        platform: "darwin",
        isDarkAppearance: false,
      });
      const png = FS.readFileSync(Path.join(import.meta.dirname, "../resources", name));
      expect(png.readUInt32BE(16) / MAC_DOCK_ICON_SCALE_FACTOR).toBe(512);
      expect(png.readUInt32BE(20) / MAC_DOCK_ICON_SCALE_FACTOR).toBe(512);
    },
  );

  it("falls back to the default icon for the dark preference off macOS", () => {
    expect(
      desktopAppIconResourceName({ icon: "dark", platform: "linux", isDarkAppearance: false }),
    ).toBe("icon.png");
    expect(
      desktopAppIconResourceName({ icon: "dark", platform: "win32", isDarkAppearance: false }),
    ).toBe("icon.ico");
    expect(
      desktopAppIconResourceName({ icon: "default", platform: "linux", isDarkAppearance: true }),
    ).toBe("icon.png");
    expect(
      desktopAppIconResourceName({ icon: "default", platform: "win32", isDarkAppearance: true }),
    ).toBe("icon.ico");
  });

  it("leaves the Liquid Glass bundle icon alone for the Stable macOS dark preference", () => {
    expect(
      usesMacBundleAppIcon({
        icon: "dark",
        platform: "darwin",
        usesLegacyDockIcon: false,
      }),
    ).toBe(true);
    expect(
      usesMacBundleAppIcon({
        icon: "dark",
        platform: "darwin",
        usesLegacyDockIcon: true,
      }),
    ).toBe(false);
    expect(
      usesMacBundleAppIcon({
        icon: "default",
        platform: "darwin",
        usesLegacyDockIcon: false,
      }),
    ).toBe(false);
    expect(
      usesMacBundleAppIcon({
        icon: "icon",
        platform: "darwin",
        usesLegacyDockIcon: false,
      }),
    ).toBe(false);
    expect(
      usesMacBundleAppIcon({
        icon: "default",
        platform: "linux",
        usesLegacyDockIcon: false,
      }),
    ).toBe(false);
    expect(
      usesMacBundleAppIcon({
        icon: "default",
        platform: "win32",
        usesLegacyDockIcon: false,
      }),
    ).toBe(false);
  });
});

describe("desktop app icon preference persistence", () => {
  it.each(["default", "dark"] as const)(
    "resets an unknown value to the configured %s fallback on disk",
    (fallbackIcon) => {
      const filePath = temporaryIconPath();
      FS.writeFileSync(filePath, "future-icon", "utf8");

      expect(readDesktopAppIconPreference(filePath, { fallbackIcon })).toBe(fallbackIcon);
      expect(FS.readFileSync(filePath, "utf8")).toBe(fallbackIcon);
    },
  );

  it.each([undefined, "   \n"])(
    "uses the configured fallback for a missing or blank preference without writing (%j)",
    (stored) => {
      const filePath = temporaryIconPath();
      if (stored !== undefined) FS.writeFileSync(filePath, stored, "utf8");

      expect(readDesktopAppIconPreference(filePath, { fallbackIcon: "dark" })).toBe("dark");
      if (stored === undefined) {
        expect(FS.existsSync(filePath)).toBe(false);
      } else {
        expect(FS.readFileSync(filePath, "utf8")).toBe(stored);
      }
    },
  );

  it("round-trips a written selection", () => {
    const filePath = temporaryIconPath();
    writeDesktopAppIconPreference(filePath, "dark");

    expect(readDesktopAppIconPreference(filePath)).toBe("dark");
  });

  it("keeps a supported selection and its stored bytes despite a different fallback", () => {
    const filePath = temporaryIconPath();
    FS.writeFileSync(filePath, " icon\n", "utf8");

    expect(readDesktopAppIconPreference(filePath, { fallbackIcon: "dark" })).toBe("icon");
    expect(FS.readFileSync(filePath, "utf8")).toBe(" icon\n");
  });

  it.each([undefined, "dark"] as const)(
    "reads a retired Beta choice as the %s fallback and leaves the file untouched",
    (fallbackIcon) => {
      const filePath = temporaryIconPath();
      FS.writeFileSync(filePath, "beta\n", "utf8");

      expect(
        readDesktopAppIconPreference(filePath, fallbackIcon ? { fallbackIcon } : undefined),
      ).toBe(fallbackIcon ?? "default");
      expect(FS.readFileSync(filePath, "utf8")).toBe("beta\n");
    },
  );
});
