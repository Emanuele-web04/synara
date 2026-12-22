import { runProcess } from "../processRunner.ts";
import type { MigrationSnapshotCopier } from "./MigrationBackup.ts";

/** Node cannot request an APFS clone via fs.copyFile, so call /bin/cp -c by absolute path; non-cloning volumes get a full copy. */
const cloneWithSystemCp: MigrationSnapshotCopier = async (sourcePath, destinationPath) => {
  const { code, signal } = await runProcess("/bin/cp", ["-c", sourcePath, destinationPath], {
    timeoutMs: 120_000,
    maxBufferBytes: 8192,
    outputMode: "truncate",
  });
  // The runner resolves when a signal it did not send ends the process.
  if (code !== 0) throw new Error(`cp did not finish the copy (signal=${signal ?? "none"}).`);
};

export const platformMigrationSnapshotCopier = (
  platform: NodeJS.Platform = process.platform,
): MigrationSnapshotCopier | undefined => (platform === "darwin" ? cloneWithSystemCp : undefined);
