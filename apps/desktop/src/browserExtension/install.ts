import * as FS from "node:fs/promises";
import * as Path from "node:path";
import { randomUUID } from "node:crypto";

// Chrome remembers an absolute path. Keep it outside versioned resources and
// never copy relay secrets or Chrome's generated metadata into the bundle.
export async function installExtension(source: string, home: string, refreshOnly = false) {
  const folder = Path.join(home, "unpacked");
  const existing = await FS.lstat(folder).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
    return undefined;
  });
  if (!existing && refreshOnly) return folder;
  if (existing && !existing.isDirectory()) throw new Error("Invalid extension directory.");
  await FS.mkdir(folder, { recursive: true, mode: 0o700 });
  for (const name of ["NOTICE", "background.js", "options.html", "options.js", "manifest.json"]) {
    const destination = Path.join(folder, name);
    const bytes = await FS.readFile(Path.join(source, name));
    const tmp = destination + "." + randomUUID();
    try {
      await FS.writeFile(tmp, bytes, { flag: "wx", mode: 0o600 });
      await FS.rename(tmp, destination);
    } finally {
      await FS.rm(tmp, { force: true });
    }
  }
  return folder;
}
