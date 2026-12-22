export function normalizeBunLockfile(contents: string): string {
  try {
    const lockfile = JSON.parse(
      contents.replace(/"(?:[^"\\]|\\.)*"|,(?=\s*[}\]])/g, (token) => (token === "," ? "" : token)),
    ) as { lockfileVersion?: number; workspaces?: Record<string, { version?: string }> };
    if (lockfile.lockfileVersion !== 3 || !lockfile.workspaces) return contents;
    for (const workspace of Object.values(lockfile.workspaces)) {
      if (typeof workspace.version === "string") delete workspace.version;
    }
    return JSON.stringify(lockfile);
  } catch {
    return contents;
  }
}
