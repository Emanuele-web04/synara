import * as fs from "node:fs/promises";
import path from "node:path";
import { isPathInside } from "@synara/shared/pathContainment";
import { Effect } from "effect";

import type { GitCoreShape } from "./git/Services/GitCore";

async function lstatIfPresent(filename: string) {
  try {
    return await fs.lstat(filename);
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw cause;
  }
}

/** Check only paths known to the index. Ordinary Git status and patches can miss this data. */
export function hasUnrecoverableWorktreeState(input: {
  readonly git: Pick<GitCoreShape, "execute">;
  readonly cwd: string;
}): Effect.Effect<boolean, Error> {
  return input.git
    .execute({
      operation: "ManagedWorktrees.unrecoverableState",
      cwd: input.cwd,
      args: ["ls-files", "-v", "-z"],
      timeoutMs: 10_000,
      maxOutputBytes: 4 * 1024 * 1024,
      outputMode: "truncate",
    })
    .pipe(
      Effect.flatMap(({ stdout, stdoutTruncated }) => {
        if (stdoutTruncated || stdout.includes("\ufffd") || (stdout && !stdout.endsWith("\0"))) {
          return Effect.succeed(true);
        }
        return Effect.tryPromise({
          try: async () => {
            const root = await fs.realpath(input.cwd);
            const directories = new Set<string>();
            const hiddenFiles: string[] = [];
            for (const entry of stdout.split("\0").slice(0, -1)) {
              // Lowercase tags indicate assume-unchanged; S indicates skip-worktree.
              if (!/^[HhSs] /.test(entry)) return true;
              const filename = entry.slice(2);
              const absolute = path.resolve(root, filename);
              const relative = path.relative(root, absolute);
              if (
                relative.length === 0 ||
                !isPathInside(root, absolute) ||
                relative.split(path.sep).join("/") !== filename
              ) {
                return true;
              }
              if (entry[0] !== "H") hiddenFiles.push(absolute);
              for (
                let parent = path.dirname(absolute);
                parent !== root && !directories.has(parent);
                parent = path.dirname(parent)
              ) {
                directories.add(parent);
              }
            }

            const missingDirectories = new Set<string>();
            // Parents are shorter, so Git metadata checks never traverse a symlinked ancestor.
            for (const directory of [...directories].toSorted((a, b) => a.length - b.length)) {
              const metadata = missingDirectories.has(path.dirname(directory))
                ? undefined
                : await lstatIfPresent(directory);
              if (!metadata) {
                missingDirectories.add(directory);
              } else if (
                !metadata.isDirectory() ||
                (await lstatIfPresent(path.join(directory, ".git")))
              ) {
                return true;
              }
            }

            // An absent skip-worktree entry is expected in an ordinary sparse checkout.
            for (const filename of hiddenFiles) {
              if (
                !missingDirectories.has(path.dirname(filename)) &&
                (await lstatIfPresent(filename))
              ) {
                return true;
              }
            }
            return false;
          },
          catch: (cause) => (cause instanceof Error ? cause : new Error(String(cause))),
        });
      }),
    );
}
