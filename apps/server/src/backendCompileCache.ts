import * as Module from "node:module";

const BACKEND_COMPILE_CACHE_ENV = "SYNARA_BACKEND_COMPILE_CACHE";

/** Node reads NODE_COMPILE_CACHE at start, so removing it keeps this cache while spawned CLIs and terminals stop inheriting it. */
export function releaseBackendCompileCacheEnvironment(env: NodeJS.ProcessEnv): boolean {
  const owned = env[BACKEND_COMPILE_CACHE_ENV];
  if (owned === undefined) return false;
  delete env[BACKEND_COMPILE_CACHE_ENV];
  if (owned.length > 0 && env.NODE_COMPILE_CACHE === owned) {
    delete env.NODE_COMPILE_CACHE;
    return true;
  }
  return false;
}

export const BACKEND_COMPILE_CACHE_FLUSH_DELAY_MS = 10_000;

interface CompileCacheFlushDependencies {
  readonly flush: (() => void) | undefined;
  readonly schedule: (run: () => void, delayMs: number) => { unref?: () => unknown };
}

/** Node writes the compile cache at exit, slowing the first quit after an update; write it once startup has settled instead. */
export function scheduleBackendCompileCacheFlush(
  ownsCache: boolean,
  dependencies: CompileCacheFlushDependencies = {
    flush: (Module as { flushCompileCache?: () => void }).flushCompileCache,
    schedule: setTimeout,
  },
): boolean {
  const { flush } = dependencies;
  if (!ownsCache || typeof flush !== "function") return false;
  const timer = dependencies.schedule(() => {
    try {
      flush();
    } catch {}
  }, BACKEND_COMPILE_CACHE_FLUSH_DELAY_MS);
  timer.unref?.();
  return true;
}
