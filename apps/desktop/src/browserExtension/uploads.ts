// FILE: browserExtension/uploads.ts
// Purpose: Which files an agent may attach to a page. A path from the model is a
//          request, never an authority: it resolves against the thread's own
//          workspace and anything outside it is refused, not guessed around.
// Layer: Desktop browser extension relay

import { realpath, stat } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";

const MAX_FILES = 10;
const MAX_FILE_BYTES = 2_147_483_647;
const MAX_TOTAL_BYTES = 256 * 1024 * 1024;

export interface GrantedUpload {
  /** The real path Chrome opens: symlinks resolved, containment already proved. */
  readonly path: string;
  readonly name: string;
  readonly bytes: number;
}

function refused(message: string): Error {
  return new Error(`Cannot attach files: ${message}`);
}

/** The granted roots: exactly the workspace the caller's thread resolves to. */
function grantedRoot(root: unknown): string {
  if (typeof root !== "string" || !isAbsolute(root)) {
    throw refused("this call has no workspace to attach from.");
  }
  return root;
}

/**
 * Every requested path must resolve inside `root`, survive `realpath` (so a
 * symlink out of the workspace is caught), and be a regular file. One bad path
 * refuses the whole call: a partial attach would quietly submit the wrong form.
 */
export async function resolveGrantedUploads(
  root: unknown,
  requested: unknown,
): Promise<readonly GrantedUpload[]> {
  const workspace = grantedRoot(root);
  if (!Array.isArray(requested) || requested.length === 0) {
    throw refused("name at least one file from this thread's workspace.");
  }
  if (requested.length > MAX_FILES) {
    throw refused(`attach at most ${MAX_FILES} files at once.`);
  }
  const realRoot = await realpath(workspace).catch(() => null);
  if (realRoot === null) throw refused("this thread's workspace is not on disk.");

  const files: GrantedUpload[] = [];
  const seen = new Set<string>();
  let total = 0;
  for (const entry of requested) {
    if (typeof entry !== "string" || entry.trim() === "") {
      throw refused("each path must be a non-empty string.");
    }
    const candidate = isAbsolute(entry) ? entry : resolve(realRoot, entry);
    const real = await realpath(candidate).catch(() => null);
    if (real === null) throw refused(`${entry} is not in this thread's workspace.`);
    const inside = relative(realRoot, real);
    if (inside === "" || inside === ".." || inside.startsWith(`..${sep}`) || isAbsolute(inside)) {
      throw refused(`${entry} is outside this thread's workspace.`);
    }
    if (seen.has(real)) continue;
    const info = await stat(real);
    if (!info.isFile()) throw refused(`${entry} is not a regular file.`);
    if (info.size > MAX_FILE_BYTES) throw refused(`${entry} is too large to attach.`);
    total += info.size;
    if (total > MAX_TOTAL_BYTES) throw refused("these files are too large to attach together.");
    seen.add(real);
    files.push({ path: real, name: inside.split(sep).join("/"), bytes: info.size });
  }
  return files;
}
