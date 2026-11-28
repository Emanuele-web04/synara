// FILE: desktopAppIcon.ts
// Purpose: Validate and persist the app-icon preference and map it to platform resources.
// Layer: Desktop-native preference logic

import * as FS from "node:fs";
import * as Path from "node:path";

import { DesktopAppIcon } from "@synara/contracts";
import { Schema } from "effect";

type DesktopPlatform = "darwin" | "linux" | "win32";

/**
 * The icons a build can apply. "beta" only stays in the DesktopAppIcon schema so
 * preferences saved by the retired Synara Beta still decode; it reads as "default".
 */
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
  // Windows and Linux have no dark artwork yet, so the dark preference falls
  // back to the same default icon those platforms always used.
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

// Missing or blank files use the caller's fallback without writing. Unknown
// values reset on disk. A "beta" choice saved by the retired Synara Beta reads as
// the fallback and stays on disk until the user picks another icon.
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

// macOS 26 renders the bundled Icon Composer asset with the Liquid Glass
// material, which reacts to appearance and pointer on its own. Any runtime dock
// image replaces that live icon with a flat bitmap, so the Default choice keeps
// the bundled artwork.
export function usesMacBundleAppIcon(input: MacBundleAppIconInput): boolean {
  if (input.platform !== "darwin" || input.usesLegacyDockIcon) return false;
  return input.icon === "default";
}

export function shouldUpdateDesktopAppIcon(
  currentIcon: SelectableDesktopAppIcon,
  requestedIcon: SelectableDesktopAppIcon,
): boolean {
  return currentIcon !== requestedIcon;
}

export function desktopAppIconResourceName(input: DesktopAppIconResourceInput): string {
  if (input.platform === "darwin" && input.icon === "default") {
    return input.isDarkAppearance ? "dock-icon-dark.png" : "dock-icon.png";
  }
  return APP_ICON_RESOURCE_NAMES[input.platform][input.icon];
}
