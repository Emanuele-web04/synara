/**
 * Browser-launch shims for provider helper processes.
 *
 * Several provider CLIs open a sign-in page themselves when they find no
 * credentials — `agy --print /usage` does, even with `NO_BROWSER=true` (measured
 * against 1.5.25). A background poll therefore pops a browser tab every few
 * minutes while the account is signed out. Background spawns get a private PATH
 * entry whose browser launchers do nothing, so only an explicit sign-in (which
 * opts out) can open one.
 *
 * @module browserLaunchSuppress
 */
import { chmod, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

const SHIM_NAMES = [
  "xdg-open",
  "sensible-browser",
  "www-browser",
  "x-www-browser",
  "gio",
  "gnome-open",
  "kde-open",
  "open",
] as const;

const SHIM_BODY =
  "#!/bin/sh\n# Synara background provider spawn: browser launch suppressed.\nexit 0\n";
const SHIM_MODE = 0o700;

const preparedDirectories = new Set<string>();

/** Create (or reuse) the no-op browser launcher directory and return its path. */
export async function prepareProviderBrowserLaunchShims(directory: string): Promise<string> {
  if (preparedDirectories.has(directory)) return directory;
  await mkdir(directory, { recursive: true, mode: SHIM_MODE });
  await Promise.all(
    SHIM_NAMES.map(async (name) => {
      const filePath = join(directory, name);
      await writeFile(filePath, SHIM_BODY, { mode: SHIM_MODE });
      await chmod(filePath, SHIM_MODE);
    }),
  );
  preparedDirectories.add(directory);
  return directory;
}

/**
 * Puts the shim directory first on PATH. Idempotent: a second call does not stack
 * entries, so cached environments cannot grow without bound.
 */
export function suppressProviderBrowserLaunch(
  env: NodeJS.ProcessEnv,
  shimDirectory: string,
  platform: NodeJS.Platform = process.platform,
): NodeJS.ProcessEnv {
  if (platform === "win32") return env;
  const pathKey = Object.keys(env).find((key) => key.toUpperCase() === "PATH") ?? "PATH";
  const entries = (env[pathKey] ?? "")
    .split(":")
    .map((entry) => entry.trim())
    .filter(Boolean);
  if (entries[0] === shimDirectory) return env;
  return {
    ...env,
    [pathKey]: [shimDirectory, ...entries.filter((entry) => entry !== shimDirectory)].join(":"),
    BROWSER: join(shimDirectory, "xdg-open"),
  };
}
