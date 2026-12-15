import type { Shell } from "electron";
import { isMacAppBundlePath } from "@synara/shared/filesystemPlatform";

export async function showInFileManager(
  resolvedPath: string,
  isDirectory: boolean,
  platform: NodeJS.Platform,
  shell: Pick<Shell, "openPath" | "showItemInFolder">,
): Promise<void> {
  if (isDirectory && !isMacAppBundlePath(resolvedPath, platform)) {
    const errorMessage = await shell.openPath(resolvedPath);
    if (errorMessage.trim().length > 0) {
      throw new Error(errorMessage);
    }
    return;
  }

  shell.showItemInFolder(resolvedPath);
}
