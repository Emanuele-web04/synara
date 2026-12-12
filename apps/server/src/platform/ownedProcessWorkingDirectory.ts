import { readlink } from "node:fs/promises";
import path from "node:path";

/** Read only the supplied child PID. Other platforms keep the recorded launch cwd. */
export async function readOwnedProcessWorkingDirectory(pid: number): Promise<string | null> {
  if (process.platform !== "linux" || !Number.isSafeInteger(pid) || pid <= 0) return null;
  try {
    const cwd = await readlink(`/proc/${pid}/cwd`);
    return path.isAbsolute(cwd) ? cwd : null;
  } catch {
    // The PID can exit, or procfs can be unavailable or restricted.
    return null;
  }
}
