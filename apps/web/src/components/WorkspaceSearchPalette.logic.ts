import type { ProjectEntry } from "@synara/contracts";
import { isLocalAbsolutePath } from "@synara/shared/path";

import { expandProjectHomePath } from "~/lib/projectPaths";
import {
  resolveDockFileOpenTarget,
  resolveWorkspaceDirectoryOpenTarget,
} from "~/lib/workspaceFileOpener";

const FILE_POSITION_SUFFIX_PATTERN = /:\d+(?::\d+)?$/;

function stripFilePositionSuffix(path: string): string {
  return path.replace(FILE_POSITION_SUFFIX_PATTERN, "");
}

export function isWorkspaceSearchFilesystemPathQuery(query: string): boolean {
  const trimmed = query.trim();
  if (trimmed.length === 0) {
    return false;
  }
  if (trimmed.startsWith("~/") || trimmed.startsWith("~\\")) {
    return true;
  }
  return isLocalAbsolutePath(stripFilePositionSuffix(trimmed));
}

export function resolveWorkspaceSearchFilesystemTarget(
  query: string,
  cwd: string | null,
  homeDir: string | null,
): ProjectEntry | null {
  const trimmed = query.trim();
  if (!isWorkspaceSearchFilesystemPathQuery(trimmed)) {
    return null;
  }

  const withoutPosition = stripFilePositionSuffix(trimmed);
  const expandedPath =
    withoutPosition.startsWith("~/") || withoutPosition.startsWith("~\\")
      ? expandProjectHomePath(withoutPosition, homeDir)
      : withoutPosition;

  if (
    expandedPath === withoutPosition &&
    (withoutPosition.startsWith("~/") || withoutPosition.startsWith("~\\"))
  ) {
    return null;
  }

  const directoryPath = resolveWorkspaceDirectoryOpenTarget(expandedPath, cwd);
  if (directoryPath !== null) {
    return { kind: "directory", path: directoryPath };
  }
  const filePath = resolveDockFileOpenTarget(expandedPath, cwd);
  return filePath === null ? null : { kind: "file", path: filePath };
}
