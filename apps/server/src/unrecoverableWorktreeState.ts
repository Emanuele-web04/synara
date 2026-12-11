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

async function hasProtectedFiles(root: string, dependencies?: Set<string>): Promise<boolean> {
  const pending = [root];
  while (pending.length > 0) {
    const directory = pending.pop()!;
    const inDependencies =
      dependencies && path.relative(root, directory).split(path.sep).includes("node_modules");
    for await (const entry of await fs.opendir(directory)) {
      if (entry.name.includes("\ufffd")) return true;
      if (inDependencies && /^(?:\.env(?:\..*)?|\.npmrc|.*\.(?:key|pem))$/i.test(entry.name))
        return true;
      if (entry.name.toLowerCase() === ".git") {
        if (directory !== root) return true;
      } else if (entry.isDirectory()) {
        const child = path.join(directory, entry.name);
        if (!inDependencies && entry.name === "node_modules")
          dependencies?.add(path.relative(root, child));
        pending.push(child);
      }
    }
  }
  return false;
}

/** Inspect the index and untracked files independently of Git status preferences. */
export function hasUnrecoverableWorktreeState(input: {
  readonly git: Pick<GitCoreShape, "execute">;
  readonly cwd: string;
  readonly dependencies?: Set<string>;
}): Effect.Effect<boolean, Error> {
  return input.git
    .execute({
      operation: "ManagedWorktrees.unrecoverableState",
      cwd: input.cwd,
      args: ["ls-files", "--cached", "--others", "--exclude-standard", "-v", "-z"],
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
            input.dependencies?.clear();
            const root = await fs.realpath(input.cwd);
            const directories = new Set<string>();
            const hiddenFiles: string[] = [];
            for (const entry of stdout.split("\0").slice(0, -1)) {
              // Untracked entries carry "?" and must veto cleanup. Lowercase tracked
              // tags indicate assume-unchanged; S indicates skip-worktree.
              if (!/^[HhSs] /.test(entry)) return true;
              const filename = entry.slice(2);
              // Never relocate a dependency tree containing tracked files.
              if (input.dependencies && filename.split("/").includes("node_modules")) return true;
              const absolute = path.resolve(root, filename);
              const relative = path.relative(root, absolute);
              if (
                relative.length === 0 ||
                !isPathInside(root, absolute) ||
                relative.split(path.sep).join("/") !== filename
              ) {
                return true;
              }
              if (entry[0] === "H") continue;
              hiddenFiles.push(absolute);
              for (
                let parent = path.dirname(absolute);
                parent !== root && !directories.has(parent);
                parent = path.dirname(parent)
              ) {
                directories.add(parent);
              }
            }

            const missingDirectories = new Set<string>();
            // Check shorter paths first so hidden-file probes do not traverse a symlinked parent.
            for (const directory of [...directories].toSorted((a, b) => a.length - b.length)) {
              const metadata = missingDirectories.has(path.dirname(directory))
                ? undefined
                : await lstatIfPresent(directory);
              if (!metadata) {
                missingDirectories.add(directory);
              } else if (!metadata.isDirectory()) {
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
            // Even incomplete nested repositories can contain objects or refs
            // that Git omits from every status and index probe above.
            return hasProtectedFiles(root, input.dependencies);
          },
          catch: (cause) => (cause instanceof Error ? cause : new Error(String(cause))),
        });
      }),
    );
}
