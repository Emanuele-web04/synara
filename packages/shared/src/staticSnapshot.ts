import fs from "node:fs";
import path from "node:path";

const ASAR_SUFFIX = ".asar";

export function findAsarArchivePath(candidatePath: string): string | null {
  const segments = candidatePath.split(/[/\\]/);
  const archiveIndex = segments.findIndex((segment) => segment.endsWith(ASAR_SUFFIX));
  if (archiveIndex === -1) {
    return null;
  }
  return segments.slice(0, archiveIndex + 1).join(path.sep);
}

export function snapshotDirectoryName(signature: string): string {
  return signature.replace(/[^a-zA-Z0-9._-]/g, "_");
}

export interface StaticSnapshotInput {
  readonly sourceDir: string;
  readonly cacheRoot: string;
  readonly signature: string;
  readonly sentinelFile?: string;
}

export interface StaticSnapshotResult {
  readonly dir: string;
  readonly reused: boolean;
}

function copyDirectoryRecursive(sourceDir: string, targetDir: string): void {
  // Manual walk instead of fs.cpSync: Electron's asar-patched fs supports readdir/readFile/stat in archives but not cpSync's copyFile path.
  fs.mkdirSync(targetDir, { recursive: true });
  for (const entry of fs.readdirSync(sourceDir, { withFileTypes: true })) {
    const sourcePath = path.join(sourceDir, entry.name);
    const targetPath = path.join(targetDir, entry.name);
    if (entry.isDirectory()) {
      copyDirectoryRecursive(sourcePath, targetPath);
    } else if (entry.isFile()) {
      fs.writeFileSync(targetPath, fs.readFileSync(sourcePath));
    }
  }
}

function pruneStaleSnapshots(cacheRoot: string, keepName: string): void {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(cacheRoot, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (entry.name === keepName) continue;
    try {
      fs.rmSync(path.join(cacheRoot, entry.name), { recursive: true, force: true });
    } catch {
      // A stale snapshot held open elsewhere is disk waste, not a correctness
      // problem; the next launch retries the prune.
    }
  }
}

/** Copy into a temp dir and rename atomically so a crash never leaves a half-snapshot that looks complete. */
export function ensureStaticSnapshot(input: StaticSnapshotInput): StaticSnapshotResult {
  const sentinelFile = input.sentinelFile ?? "index.html";
  const snapshotName = snapshotDirectoryName(input.signature);
  const snapshotDir = path.join(input.cacheRoot, snapshotName);

  if (fs.existsSync(path.join(snapshotDir, sentinelFile))) {
    pruneStaleSnapshots(input.cacheRoot, snapshotName);
    return { dir: snapshotDir, reused: true };
  }

  if (!fs.existsSync(path.join(input.sourceDir, sentinelFile))) {
    throw new Error(`Static snapshot source is missing ${sentinelFile}: ${input.sourceDir}`);
  }

  fs.mkdirSync(input.cacheRoot, { recursive: true });
  const stagingDir = path.join(input.cacheRoot, `.staging-${snapshotName}-${process.pid}`);
  fs.rmSync(stagingDir, { recursive: true, force: true });
  try {
    copyDirectoryRecursive(input.sourceDir, stagingDir);
    fs.renameSync(stagingDir, snapshotDir);
  } catch (error) {
    fs.rmSync(stagingDir, { recursive: true, force: true });
    // Lost the rename race to a concurrent process: its completed copy is equivalent, so serve it.
    if (fs.existsSync(path.join(snapshotDir, sentinelFile))) {
      return { dir: snapshotDir, reused: true };
    }
    throw error;
  }

  pruneStaleSnapshots(input.cacheRoot, snapshotName);
  return { dir: snapshotDir, reused: false };
}
