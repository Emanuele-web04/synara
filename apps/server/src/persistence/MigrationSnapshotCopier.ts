// Chooses how a pre-migration snapshot copies the database file on this platform.
import { runProcess } from "../processRunner.ts";
import type { MigrationSnapshotCopier } from "./MigrationBackup.ts";

/**
 * APFS can clone a file in constant time and space. Node cannot request that
 * through `fs.copyFile` on macOS, so this asks the system `cp`. The absolute
 * path keeps a different `cp` on PATH out of it. On a volume that cannot clone,
 * `cp -c` copies the bytes instead, which is still a complete snapshot.
 */
const cloneWithSystemCp: MigrationSnapshotCopier = async (sourcePath, destinationPath) => {
  const { code, signal } = await runProcess("/bin/cp", ["-c", sourcePath, destinationPath], {
    timeoutMs: 120_000,
    maxBufferBytes: 8192,
    outputMode: "truncate",
  });
  // The runner resolves when a signal it did not send ends the process.
  if (code !== 0) throw new Error(`cp did not finish the copy (signal=${signal ?? "none"}).`);
};

/**
 * The copier for this platform, or `undefined` where copying the whole file is
 * no faster than a VACUUM snapshot. Windows and Linux keep the VACUUM snapshot.
 */
export const platformMigrationSnapshotCopier = (
  platform: NodeJS.Platform = process.platform,
): MigrationSnapshotCopier | undefined => (platform === "darwin" ? cloneWithSystemCp : undefined);
