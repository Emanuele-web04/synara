import { isSupportedLocalPreviewFilePath } from "@synara/shared/localPreviewFiles";
import {
  isLocalAbsolutePath,
  isWorkspaceRelativePathSafe,
  localPathsEqual,
  workspaceRelativePathOf,
} from "@synara/shared/path";
import { isScratchWorkspacePath } from "@synara/shared/threadWorkspace";
import type { QueryClient } from "@tanstack/react-query";
import { createContext, useContext } from "react";

import { openInPreferredEditor } from "../editorPreferences";
import { readNativeApi } from "../nativeApi";
import { projectReadFileQueryOptions } from "./projectReactQuery";

export interface WorkspaceFileOpener {
  openFile: (path: string, beforeOpen?: () => void) => boolean;
  openFileReference?: (
    path: string,
    beforeOpen?: () => void,
    position?: { x: number; y: number },
  ) => Promise<boolean>;
  prefetchFile?: (path: string) => void;
}

export const WorkspaceFileOpenerContext = createContext<WorkspaceFileOpener | null>(null);

export function useWorkspaceFileOpener(): WorkspaceFileOpener | null {
  return useContext(WorkspaceFileOpenerContext);
}

const FILE_POSITION_SUFFIX_PATTERN = /:\d+(?::\d+)?$/;
const TRAILING_PATH_SEPARATOR_PATTERN = /[\\/]+$/;
const SYNARA_PUBLIC_ASSET_PATH_PREFIXES = [
  "/central-icons-reversed/",
  "/central-icons-fill/",
] as const;
const SYNARA_WEB_PUBLIC_WORKSPACE_DIR = "apps/web/public";

function resolveSynaraPublicAssetOpenTarget(path: string, workspaceRoot: string | null) {
  if (!workspaceRoot) {
    return null;
  }
  const normalizedPath = path.replace(/\\/g, "/");
  if (!SYNARA_PUBLIC_ASSET_PATH_PREFIXES.some((prefix) => normalizedPath.startsWith(prefix))) {
    return null;
  }
  const relativePath = `${SYNARA_WEB_PUBLIC_WORKSPACE_DIR}${normalizedPath}`;
  return isWorkspaceRelativePathSafe(relativePath) ? relativePath : null;
}

export function resolveWorkspaceDirectoryOpenTarget(
  rawPath: string,
  workspaceRoot: string | null,
): string | null {
  if (!workspaceRoot) {
    return null;
  }
  const withoutPosition = rawPath.trim().replace(FILE_POSITION_SUFFIX_PATTERN, "");
  if (withoutPosition.length === 0) {
    return null;
  }
  // Keep ".." intact so the containment checks still reject traversal.
  const directoryPath = withoutPosition
    .replaceAll("\\", "/")
    .split("/")
    .filter((segment) => segment !== ".")
    .join("/");
  if (localPathsEqual(directoryPath, workspaceRoot)) {
    return "";
  }
  if (!TRAILING_PATH_SEPARATOR_PATTERN.test(withoutPosition)) {
    return null;
  }
  const withoutTrailingSeparators = directoryPath.replace(TRAILING_PATH_SEPARATOR_PATTERN, "");
  if (isWorkspaceRelativePathSafe(withoutTrailingSeparators)) {
    return withoutTrailingSeparators.replaceAll("\\", "/");
  }
  return workspaceRelativePathOf(withoutTrailingSeparators, workspaceRoot);
}

export function resolveWorkspaceFileOpenTarget(
  rawPath: string,
  workspaceRoot: string | null,
): string | null {
  const withoutPosition = rawPath.trim().replace(FILE_POSITION_SUFFIX_PATTERN, "");
  if (withoutPosition.length === 0) {
    return null;
  }
  if (isWorkspaceRelativePathSafe(withoutPosition)) {
    return withoutPosition;
  }
  if (!workspaceRoot) {
    return null;
  }
  const workspaceRelativePath = workspaceRelativePathOf(withoutPosition, workspaceRoot);
  if (workspaceRelativePath) {
    return workspaceRelativePath;
  }
  // CentralIcon assets are linked in chat as Vite root URLs but the file viewer needs the repo path.
  return resolveSynaraPublicAssetOpenTarget(withoutPosition, workspaceRoot);
}

export function resolveScratchPreviewFileOpenTarget(rawPath: string): string | null {
  const withoutPosition = rawPath.trim().replace(FILE_POSITION_SUFFIX_PATTERN, "");
  if (!isScratchWorkspacePath(withoutPosition)) {
    return null;
  }
  return isSupportedLocalPreviewFilePath(withoutPosition) ? withoutPosition : null;
}

export function resolveDockFileOpenTarget(
  rawPath: string,
  workspaceRoot: string | null,
): string | null {
  const withoutPosition = rawPath.trim().replace(FILE_POSITION_SUFFIX_PATTERN, "");
  if (withoutPosition.length === 0) {
    return null;
  }
  const workspaceTarget = workspaceRoot
    ? resolveWorkspaceFileOpenTarget(rawPath, workspaceRoot)
    : null;
  if (workspaceTarget) {
    return workspaceTarget;
  }
  if (isLocalAbsolutePath(withoutPosition)) {
    return withoutPosition;
  }
  return resolveScratchPreviewFileOpenTarget(rawPath);
}

export async function openWorkspaceFileReference(
  opener: WorkspaceFileOpener | null,
  path: string,
  position?: { x: number; y: number },
): Promise<void> {
  if (opener?.openFileReference) {
    if (await opener.openFileReference(path, undefined, position)) {
      return;
    }
  } else if (opener?.openFile(path)) {
    return;
  }
  void openWorkspacePathExternally(path).catch(() => undefined);
}

export function openWorkspacePathExternally(path: string): Promise<void> {
  const api = readNativeApi();
  if (!api) {
    console.warn("Native API not found. Unable to open file in editor.");
    return Promise.resolve();
  }
  return openInPreferredEditor(api, path).then(() => undefined);
}

export function prefetchWorkspaceFile(
  queryClient: QueryClient,
  workspaceRoot: string,
  relativePath: string,
): void {
  if (isSupportedLocalPreviewFilePath(relativePath)) {
    return;
  }
  // Bare filenames make the read RPC fall back to a tracked-index lookup that can build the workspace index, so skip hover warm-up.
  if (!relativePath.includes("/")) {
    return;
  }
  void queryClient.prefetchQuery(projectReadFileQueryOptions({ cwd: workspaceRoot, relativePath }));
  void import("./syntaxHighlighting")
    .then((module) =>
      module.getSyntaxHighlighterPromise(module.getSyntaxLanguageForPath(relativePath)),
    )
    .catch(() => undefined);
}
