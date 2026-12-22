import { statSync } from "node:fs";

/** A missing project cwd surfaces as spawn ENOENT (Node checks cwd before the binary); do not mistake it for a missing Codex install. */
export function formatMissingCodexWorkingDirectoryError(cwd: string): string {
  return `Project working directory no longer exists: ${cwd}. Relocate or reconnect the project in Synara.`;
}

export function assertCodexWorkingDirectoryExists(cwd: string): void {
  try {
    const stats = statSync(cwd);
    if (!stats.isDirectory()) {
      throw new Error(
        `Project working directory is not a directory: ${cwd}. Relocate or reconnect the project in Synara.`,
      );
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      throw new Error(formatMissingCodexWorkingDirectoryError(cwd));
    }
    throw error;
  }
}
