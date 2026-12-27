import * as FS from "node:fs";
import * as Path from "node:path";

import { DesktopAppIcon } from "@synara/contracts";
import { Schema } from "effect";

type DesktopPlatform = "darwin" | "linux" | "win32";

export type SelectableDesktopAppIcon = Exclude<DesktopAppIcon, "beta">;

interface DesktopAppIconResourceInput {
  readonly icon: SelectableDesktopAppIcon;
  readonly platform: DesktopPlatform;
  readonly isDarkAppearance: boolean;
}

const APP_ICON_RESOURCE_NAMES = {
  darwin: {
    default: "dock-icon.png",
    icon: "app-icon-macos.png",
    dark: "dock-icon-dark.png",
  },
  linux: {
    default: "icon.png",
    icon: "app-icon-linux.png",
    dark: "icon.png",
  },
  win32: {
    default: "icon.ico",
    icon: "app-icon-windows.ico",
    dark: "icon.ico",
  },
} as const satisfies Record<DesktopPlatform, Record<SelectableDesktopAppIcon, string>>;

// AppKit keeps the Dock image redrawn at display scale in 16-bit color: 32 MB for 1024 points, 8 MB for the same pixels as 512 points.
export const MAC_DOCK_ICON_SCALE_FACTOR = 2;

export const isDesktopAppIcon = Schema.is(DesktopAppIcon);

export function isSelectableDesktopAppIcon(value: unknown): value is SelectableDesktopAppIcon {
  return isDesktopAppIcon(value) && value !== "beta";
}

export function writeDesktopAppIconPreference(
  filePath: string,
  icon: SelectableDesktopAppIcon,
): void {
  FS.mkdirSync(Path.dirname(filePath), { recursive: true });
  FS.writeFileSync(filePath, icon, "utf8");
}

export function readDesktopAppIconPreference(
  filePath: string,
  options: {
    readonly fallbackIcon?: SelectableDesktopAppIcon;
    readonly onResetError?: (error: unknown) => void;
  } = {},
): SelectableDesktopAppIcon {
  const fallbackIcon = options.fallbackIcon ?? "default";
  let stored: string;
  try {
    stored = FS.readFileSync(filePath, "utf8").trim();
  } catch {
    return fallbackIcon;
  }
  if (stored.length === 0 || stored === "beta") return fallbackIcon;
  if (isSelectableDesktopAppIcon(stored)) return stored;
  try {
    writeDesktopAppIconPreference(filePath, fallbackIcon);
  } catch (error) {
    options.onResetError?.(error);
  }
  return fallbackIcon;
}

interface MacBundleAppIconInput {
  readonly icon: SelectableDesktopAppIcon;
  readonly platform: DesktopPlatform;
  readonly usesLegacyDockIcon: boolean;
}

// macOS 26 renders the bundled Icon Composer asset with Liquid Glass; any runtime dock image replaces it with a flat bitmap.
export function usesMacBundleAppIcon(input: MacBundleAppIconInput): boolean {
  if (input.platform !== "darwin" || input.usesLegacyDockIcon) return false;
  return input.icon === "dark";
}

export function shouldUpdateDesktopAppIcon(
  currentIcon: SelectableDesktopAppIcon,
  requestedIcon: SelectableDesktopAppIcon,
): boolean {
  return currentIcon !== requestedIcon;
}

export function desktopAppIconResourceName(input: DesktopAppIconResourceInput): string {
  return APP_ICON_RESOURCE_NAMES[input.platform][input.icon];
}
