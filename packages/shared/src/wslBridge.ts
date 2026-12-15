import { parseWindowsWslUncPath } from "./windowsProcess";

export interface WslWorkspace {
  readonly distribution: string;
  readonly linuxPath: string;
}

export function resolveWslWorkspace(
  cwd: string,
  platform: NodeJS.Platform = process.platform,
): WslWorkspace | null {
  return platform === "win32" ? parseWindowsWslUncPath(cwd) : null;
}

export function resolveExecutionWorkingDirectory(
  cwd: string,
  platform: NodeJS.Platform = process.platform,
): string {
  return resolveWslWorkspace(cwd, platform)?.linuxPath ?? cwd;
}

export function resolveExecutionWorkspacePath(
  path: string,
  cwd: string,
  platform: NodeJS.Platform = process.platform,
): string {
  const workspace = resolveWslWorkspace(cwd, platform);
  if (!workspace) return path;
  const folder = resolveWslWorkspace(path, platform);
  if (folder?.distribution.toLowerCase() !== workspace.distribution.toLowerCase()) {
    throw new Error(
      `The additional folder '${path}' must be in the same WSL distribution as '${cwd}'.`,
    );
  }
  return folder.linuxPath;
}
