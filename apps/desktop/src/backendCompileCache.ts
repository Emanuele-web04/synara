import * as FS from "node:fs";
import * as Path from "node:path";

export const BACKEND_COMPILE_CACHE_ENV = "SYNARA_BACKEND_COMPILE_CACHE";

const CACHE_PARENT = Path.join("cache", "backend-compile");

export function resolveBackendCompileCacheDir(stateDir: string, appVersion: string): string {
  const version = appVersion.trim().replace(/[^A-Za-z0-9._-]+/g, "-") || "unknown";
  return Path.join(stateDir, CACHE_PARENT, version);
}

export function backendCompileCacheEnv(
  inherited: NodeJS.ProcessEnv,
  cacheDir: string,
): NodeJS.ProcessEnv {
  if (inherited.NODE_COMPILE_CACHE?.trim()) {
    return { [BACKEND_COMPILE_CACHE_ENV]: undefined };
  }
  return { NODE_COMPILE_CACHE: cacheDir, [BACKEND_COMPILE_CACHE_ENV]: cacheDir };
}

export async function pruneBackendCompileCaches(cacheDir: string): Promise<void> {
  const parent = Path.dirname(cacheDir);
  const current = Path.basename(cacheDir);
  let entries: FS.Dirent[];
  try {
    entries = await FS.promises.readdir(parent, { withFileTypes: true });
  } catch {
    return;
  }
  await Promise.all(
    entries
      .filter((entry) => entry.isDirectory() && entry.name !== current)
      .map((entry) =>
        FS.promises
          .rm(Path.join(parent, entry.name), { recursive: true, force: true })
          .catch(() => undefined),
      ),
  );
}
