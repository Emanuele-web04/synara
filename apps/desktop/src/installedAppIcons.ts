import {
  isBundleIdentifier,
  MAX_QUICK_CHAT_PRIVATE_APPS,
} from "@synara/shared/quickChatPrivateApps";

const ICON_SIZE = { width: 96, height: 96 } as const;

export interface InstalledAppIconReaders {
  readonly run: (file: string, args: readonly string[]) => Promise<string>;
  /** Resolves with a data URL. */
  readonly readIcon: (appPath: string, size: typeof ICON_SIZE) => Promise<string>;
}

/** The icons of the apps that are on this Mac, by bundle identifier. Without Spotlight, none are found. */
export async function installedAppIcons(
  rawBundleIds: unknown,
  { run, readIcon }: InstalledAppIconReaders,
): Promise<Record<string, string>> {
  const bundleIds = Array.isArray(rawBundleIds)
    ? rawBundleIds.filter(isBundleIdentifier).slice(0, MAX_QUICK_CHAT_PRIVATE_APPS)
    : [];
  if (bundleIds.length === 0) return {};
  try {
    const query = bundleIds.map((id) => `kMDItemCFBundleIdentifier == "${id}"`).join(" || ");
    const paths = (await run("/usr/bin/mdfind", [query]))
      .split("\n")
      .filter((path) => path.endsWith(".app"));
    if (paths.length === 0) return {};
    const found = (
      await run("/usr/bin/mdls", ["-raw", "-name", "kMDItemCFBundleIdentifier", ...paths])
    ).split("\0");
    const icons = await Promise.all(
      paths.map(async (path, index) => {
        const icon = await readIcon(path, ICON_SIZE).catch(() => null);
        return icon && bundleIds.includes(found[index] ?? "") ? [[found[index]!, icon]] : [];
      }),
    );
    return Object.fromEntries(icons.flat());
  } catch {
    return {};
  }
}
