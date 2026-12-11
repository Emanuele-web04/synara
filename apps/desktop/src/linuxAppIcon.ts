// FILE: linuxAppIcon.ts
// Purpose: Apply the app-icon preference on Linux desktops that draw app and window icons
//          from the XDG icon theme, and give a directly launched AppImage the desktop entry
//          those desktops need to find that icon.
// Layer: Desktop-native preference utility
//
// Wayland has no per-window icon in the protocols Electron uses (`setIcon` only reaches
// X11/XWayland windows). Docks, panels and launchers on Linux match the window's app_id to a
// desktop entry and draw that entry's `Icon=` name from the icon theme. The data home is
// searched before every system data dir. Override only this flavor's packaged icon name;
// user-customized entries and other app/flavor names retain their own artwork.

import * as FS from "node:fs";
import * as Path from "node:path";

import { synaraDesktopIdentity, type SynaraDesktopFlavor } from "@synara/shared/desktopIdentity";

/** Sizes the hicolor index declares under `apps`; larger artwork would be ignored. */
export const LINUX_APP_ICON_SIZES = [16, 24, 32, 48, 64, 96, 128, 256, 512] as const;

const ICON_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/**
 * Icon name of the `[Desktop Entry]` group, the only group that carries the app's own icon.
 * Null when the entry has no usable name: an absolute path belongs to whoever wrote the
 * entry and there is no theme name to cover.
 */
export function desktopEntryIconName(contents: string): string | null {
  const value = desktopEntryValue(contents, "Icon");
  return value !== null && ICON_NAME_PATTERN.test(value) ? value : null;
}

/** Trimmed value of `key` in the `[Desktop Entry]` group, or null when the key is absent. */
function desktopEntryValue(contents: string, key: string): string | null {
  let inDesktopEntry = false;
  for (const rawLine of contents.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.startsWith("[")) {
      inDesktopEntry = line === "[Desktop Entry]";
      continue;
    }
    if (!inDesktopEntry || !line.startsWith(`${key}=`)) continue;
    return line.slice(key.length + 1).trim();
  }
  return null;
}

/**
 * Icon name of the first desktop entry found for this app, searched in XDG precedence
 * (data home, then each data dir). Null when no entry exists or its icon was customized;
 * a customized higher-priority entry must not fall through to a system entry.
 */
export function resolveLinuxDesktopIconName(input: {
  readonly env: NodeJS.ProcessEnv;
  readonly homeDir: string;
  readonly flavor: SynaraDesktopFlavor;
}): string | null {
  const dataHome = linuxDataHome(input.env, input.homeDir);
  const dataDirs = linuxDataDirs(input.env);
  // Packaging uses this identity for both the executable/desktop filename and Icon= name.
  // Never repaint another flavor or an unrelated icon named by a user-customized entry.
  const iconName = synaraDesktopIdentity(input.flavor).userDataDirectoryName;
  const fileName = `${iconName}.desktop`;
  for (const directory of [dataHome, ...dataDirs]) {
    let contents: string;
    try {
      contents = FS.readFileSync(Path.join(directory, "applications", fileName), "utf8");
    } catch {
      continue;
    }
    return desktopEntryIconName(contents) === iconName ? iconName : null;
  }
  return null;
}

function linuxDataDirs(env: NodeJS.ProcessEnv): string[] {
  return (env.XDG_DATA_DIRS?.trim() || "/usr/local/share:/usr/share")
    .split(":")
    .filter((directory) => Path.isAbsolute(directory));
}

export function linuxDataHome(env: NodeJS.ProcessEnv, homeDir: string): string {
  const configured = env.XDG_DATA_HOME?.trim();
  return configured && Path.isAbsolute(configured)
    ? configured
    : Path.join(homeDir, ".local", "share");
}

/**
 * Writes `renderPng(size)` as `<dataHome>/icons/hicolor/<size>x<size>/apps/<iconName>.png`.
 * Unchanged files are left alone so restarts do not invalidate icon caches. Returns
 * whether any file changed.
 */
export function persistLinuxAppIcon(input: {
  readonly dataHome: string;
  readonly iconName: string;
  readonly renderPng: (size: number) => Buffer;
}): boolean {
  if (!ICON_NAME_PATTERN.test(input.iconName)) {
    throw new Error(`Refusing to write an icon for unsafe name: ${input.iconName}`);
  }
  let changed = false;
  for (const size of LINUX_APP_ICON_SIZES) {
    const directory = Path.join(input.dataHome, "icons", "hicolor", `${size}x${size}`, "apps");
    const target = Path.join(directory, `${input.iconName}.png`);
    const png = input.renderPng(size);
    try {
      if (FS.readFileSync(target).equals(png)) continue;
    } catch {
      // Missing or unreadable: write it.
    }
    FS.mkdirSync(directory, { recursive: true });
    // Rename over the old file so a dock reading mid-update never sees a truncated PNG.
    const temporary = `${target}.${process.pid}.tmp`;
    FS.writeFileSync(temporary, png);
    FS.renameSync(temporary, target);
    changed = true;
  }
  return changed;
}

/** Marks the AppImage entry as Synara's own, so it is the only entry Synara rewrites or removes. */
const APPIMAGE_ENTRY_MARKER_KEY = "X-Synara-AppImage-Entry";

export type LinuxAppImageDesktopEntryResult =
  | { readonly status: "written" | "unchanged" | "removed"; readonly path: string }
  | {
      readonly status: "skipped";
      readonly reason: "not-appimage" | "opted-out" | "foreign-entry" | "unsafe-path";
    };

/**
 * A directly launched AppImage installs nothing, so GNOME finds no desktop entry for the
 * window's app_id and draws a generic icon. Write a hidden entry for this flavor into the
 * data home: same file name, `Icon=` and `StartupWMClass` as the packaged entry, `NoDisplay`
 * so no menu launcher appears. `resolveLinuxDesktopIconName` then finds it and the icon is
 * installed under that name. An entry Synara did not write, a user entry claiming the same
 * window class (Gear Lever, AppImageLauncher) or the AppImageKit opt-out file always wins;
 * Synara then removes only its own entry.
 */
export function syncLinuxAppImageDesktopEntry(input: {
  readonly env: NodeJS.ProcessEnv;
  readonly homeDir: string;
  readonly execPath: string;
  readonly flavor: SynaraDesktopFlavor;
}): LinuxAppImageDesktopEntryResult {
  const appImage = input.env.APPIMAGE?.trim();
  const appDir = input.env.APPDIR?.trim();
  if (!appImage || !appDir || !Path.isAbsolute(appImage) || !Path.isAbsolute(appDir)) {
    return { status: "skipped", reason: "not-appimage" };
  }
  // An inherited APPIMAGE (Synara started from another AppImage's terminal) names another app.
  const execRelative = Path.relative(appDir, input.execPath);
  if (execRelative === "" || execRelative.startsWith("..") || Path.isAbsolute(execRelative)) {
    return { status: "skipped", reason: "not-appimage" };
  }
  if (!isFile(appImage)) return { status: "skipped", reason: "not-appimage" };
  if (CONTROL_CHARACTER_PATTERN.test(appImage)) return { status: "skipped", reason: "unsafe-path" };

  const identity = synaraDesktopIdentity(input.flavor);
  // The packaged executable, desktop file, `Icon=` and `StartupWMClass` all use this name.
  const name = identity.userDataDirectoryName;
  const fileName = `${name}.desktop`;
  const dataHome = linuxDataHome(input.env, input.homeDir);
  const dataDirs = linuxDataDirs(input.env);
  const applications = Path.join(dataHome, "applications");
  const target = Path.join(applications, fileName);
  const existing = readTextFile(target);
  const ownsExisting =
    existing !== null && desktopEntryValue(existing, APPIMAGE_ENTRY_MARKER_KEY) === "true";

  const removeOwnEntry = (
    reason: "opted-out" | "foreign-entry",
  ): LinuxAppImageDesktopEntryResult => {
    if (!ownsExisting) return { status: "skipped", reason };
    FS.rmSync(target, { force: true });
    return { status: "removed", path: target };
  };

  const optOutFiles = [
    ...[dataHome, ...dataDirs].map((directory) =>
      Path.join(directory, "appimagekit", "no_desktopintegration"),
    ),
    "/etc/appimagekit/no_desktopintegration",
  ];
  if (optOutFiles.some((file) => FS.existsSync(file))) return removeOwnEntry("opted-out");
  if (existing !== null && !ownsExisting) return { status: "skipped", reason: "foreign-entry" };
  if (dataDirs.some((directory) => isFile(Path.join(directory, "applications", fileName)))) {
    return removeOwnEntry("foreign-entry");
  }
  if (userEntryClaimsWindowClass(applications, fileName, name)) {
    return removeOwnEntry("foreign-entry");
  }

  const contents = [
    `# Written by ${identity.displayName} so the desktop can show its icon for this AppImage.`,
    "# Hidden from app menus and rewritten when the AppImage moves. Delete it to undo.",
    "[Desktop Entry]",
    "Type=Application",
    `Name=${identity.displayName}`,
    `Exec=${desktopExecArgument(appImage)} %U`,
    `Icon=${name}`,
    `StartupWMClass=${name}`,
    "Terminal=false",
    "NoDisplay=true",
    `${APPIMAGE_ENTRY_MARKER_KEY}=true`,
    "",
  ].join("\n");
  if (existing === contents) return { status: "unchanged", path: target };

  FS.mkdirSync(applications, { recursive: true });
  // Rename over the old entry so the desktop's file monitor never reads a partial file.
  const temporary = `${target}.${process.pid}.tmp`;
  FS.writeFileSync(temporary, contents, { encoding: "utf8", mode: 0o644 });
  FS.renameSync(temporary, target);
  return { status: "written", path: target };
}

// eslint-disable-next-line no-control-regex -- a desktop entry value must stay on one line.
const CONTROL_CHARACTER_PATTERN = /[\u0000-\u001f\u007f]/;

function userEntryClaimsWindowClass(
  applications: string,
  ownFileName: string,
  windowClass: string,
): boolean {
  let fileNames: string[];
  try {
    fileNames = FS.readdirSync(applications);
  } catch {
    return false;
  }
  return fileNames.some((fileName) => {
    if (fileName === ownFileName || !fileName.endsWith(".desktop")) return false;
    const contents = readTextFile(Path.join(applications, fileName));
    return contents !== null && desktopEntryValue(contents, "StartupWMClass") === windowClass;
  });
}

/**
 * Quotes one Exec argument: the Exec quoting rule first, then the string escape every
 * desktop entry value gets, and `%%` so a literal percent is not read as a field code.
 */
export function desktopExecArgument(argument: string): string {
  const quoted = `"${argument.replace(/["`$\\]/g, (character) => `\\${character}`)}"`;
  return quoted.replaceAll("\\", "\\\\").replaceAll("%", "%%");
}

function readTextFile(filePath: string): string | null {
  try {
    return FS.readFileSync(filePath, "utf8");
  } catch {
    return null;
  }
}

function isFile(filePath: string): boolean {
  try {
    return FS.statSync(filePath).isFile();
  } catch {
    return false;
  }
}
