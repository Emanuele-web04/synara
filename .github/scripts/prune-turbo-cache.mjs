// Keep only the Turbo cache entries of the run that just finished. Main saves a
// Turbo archive per commit after restoring the previous one, so without this
// every build since the last lockfile change stayed in the archive (55 MB per
// build, 218 MB after four commits). Pull requests can only hit the entries of
// main's newest build, so nothing they could use is removed.
// See .github/CI.md, "December 11 cache audit".
import { existsSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const TASK_HASH = /^[0-9a-f]{16}$/;

/** Prunes `<root>/.turbo/cache` to the tasks of the single run summary in `<root>/.turbo/runs`. */
export function pruneTurboCache(root) {
  const runs = join(root, ".turbo", "runs");
  const cache = join(root, ".turbo", "cache");
  const summaries = readdirSync(runs).filter((name) => name.endsWith(".json"));
  if (summaries.length !== 1) {
    throw new Error(`Expected one Turbo run summary in ${runs}, found ${summaries.length}.`);
  }
  const { tasks } = JSON.parse(readFileSync(join(runs, summaries[0]), "utf8"));
  if (!Array.isArray(tasks) || tasks.length === 0) {
    throw new Error(`The Turbo run summary ${summaries[0]} lists no tasks.`);
  }
  const keep = new Set();
  for (const task of tasks) {
    if (!TASK_HASH.test(String(task?.hash))) {
      throw new Error(
        `Unexpected Turbo task hash ${JSON.stringify(task?.hash)} for ${task?.taskId}.`,
      );
    }
    keep.add(task.hash);
  }
  const result = { kept: 0, keptBytes: 0, removed: 0, removedBytes: 0 };
  // Entries are `<hash>.tar.zst`, `<hash>-meta.json` and `<hash>-manifest.json`.
  for (const name of existsSync(cache) ? readdirSync(cache) : []) {
    const path = join(cache, name);
    const bytes = statSync(path).size;
    if (keep.has(name.slice(0, 16)) && /^[.-]/.test(name.slice(16))) {
      result.kept += 1;
      result.keptBytes += bytes;
    } else {
      rmSync(path, { recursive: true, force: true });
      result.removed += 1;
      result.removedBytes += bytes;
    }
  }
  // The summary describes this run only; it never belongs in the archive.
  rmSync(runs, { recursive: true, force: true });
  return result;
}

const mb = (bytes) => (bytes / 1e6).toFixed(1);

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const { kept, keptBytes, removed, removedBytes } = pruneTurboCache(process.cwd());
  console.log(
    `Turbo cache: kept ${kept} files (${mb(keptBytes)} MB), removed ${removed} (${mb(removedBytes)} MB).`,
  );
}
