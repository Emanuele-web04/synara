// FILE: browserOpeners.ts
// Purpose: PATH openers that decide what a provider CLI's "open this page in the browser" does.
// Layer: Provider process boundary
// Exports: writeBrowserOpeners, withBrowserOpeners, silentBrowserOpeners

import { chmod, mkdir, mkdtemp, rename, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

// CLIs open a page by running one of these from PATH: macOS first, then the Linux fallbacks.
// Windows openers are not on PATH, so none of this applies there.
const BROWSER_OPENER_COMMANDS = [
  "open",
  "xdg-open",
  "x-www-browser",
  "www-browser",
  "sensible-browser",
] as const;

export async function writeBrowserOpeners(directory: string, script: string): Promise<void> {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  await chmod(directory, 0o700);
  for (const command of BROWSER_OPENER_COMMANDS) {
    const target = path.join(directory, command);
    // Another command may be running one of these openers: replace them whole.
    const staged = `${target}.${process.pid}.${Date.now()}.tmp`;
    await writeFile(staged, script, { mode: 0o700 });
    await chmod(staged, 0o700);
    await rename(staged, target);
  }
}

export function withBrowserOpeners(env: NodeJS.ProcessEnv, directory: string): NodeJS.ProcessEnv {
  return { ...env, PATH: env.PATH ? `${directory}${path.delimiter}${env.PATH}` : directory };
}

// It reports success: an opener that fails makes agy try another way to open the page.
const SILENT_OPENER_SCRIPT = [
  "#!/bin/sh",
  "# Synara: a background provider command never opens the browser.",
  "exit 0",
  "",
].join("\n");

let silentDirectory: Promise<string> | undefined;

/**
 * Openers for commands Synara runs in the background, such as usage and model checks. A
 * signed-out agy opens Google's sign-in page from any command, and those run every few seconds.
 * Null on Windows.
 */
export async function silentBrowserOpeners(): Promise<string | null> {
  if (process.platform === "win32") return null;
  silentDirectory ??= mkdtemp(path.join(tmpdir(), "synara-silent-openers-"));
  const directory = await silentDirectory.catch((cause: unknown) => {
    silentDirectory = undefined;
    throw cause;
  });
  // The system can clean its temp folder while the server runs, so write them every time.
  await writeBrowserOpeners(directory, SILENT_OPENER_SCRIPT);
  return directory;
}
