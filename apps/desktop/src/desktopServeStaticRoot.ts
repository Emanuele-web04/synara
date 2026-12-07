// FILE: desktopServeStaticRoot.ts
// Purpose: Resolves static assets for `synara serve` without weakening packaged bundle integrity.
// Layer: Desktop process startup helper
// Depends on: desktop bundle-swap detection.

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { BundleChangedDuringStartupError } from "./bundleSwapDetection";

export interface ServedStaticRoot {
  readonly dir: string;
  /** True when serving a real-disk snapshot instead of reading through the asar. */
  readonly snapshotted: boolean;
}

export interface PrepareDesktopServeStaticRootInput {
  readonly configuredStaticDir: string | undefined;
  readonly resolveServedStaticRoot: (
    resolveSnapshotCacheRoot: () => string,
  ) => ServedStaticRoot | null;
  readonly onBundleChanged: (error: BundleChangedDuringStartupError) => void;
  readonly onWarning: (message: string) => void;
  readonly formatErrorMessage: (error: unknown) => string;
}

export function prepareDesktopServeStaticRoot(input: PrepareDesktopServeStaticRootInput): {
  readonly servedStaticRoot: ServedStaticRoot | null;
  readonly shouldLaunch: boolean;
  readonly cleanup: () => void;
} {
  let snapshotCacheRoot: string | undefined;
  const cleanup = () => {
    if (!snapshotCacheRoot) return;
    try {
      rmSync(snapshotCacheRoot, { recursive: true, force: true });
      snapshotCacheRoot = undefined;
    } catch {
      // Snapshot removal is best effort during shutdown.
    }
  };

  if (input.configuredStaticDir?.trim()) {
    return { servedStaticRoot: null, shouldLaunch: true, cleanup };
  }

  try {
    // Serve can run alongside the GUI or another serve process. Each instance
    // owns its snapshot cache so normal generation pruning cannot touch peers.
    const servedStaticRoot = input.resolveServedStaticRoot(
      () => (snapshotCacheRoot ??= mkdtempSync(join(tmpdir(), "synara-serve-static-"))),
    );
    if (!servedStaticRoot?.snapshotted) cleanup();
    return { servedStaticRoot, shouldLaunch: true, cleanup };
  } catch (error) {
    cleanup();
    if (error instanceof BundleChangedDuringStartupError) {
      input.onBundleChanged(error);
      return { servedStaticRoot: null, shouldLaunch: false, cleanup };
    }
    input.onWarning(
      `[desktop] Failed to prepare static asset snapshot for serve: ${input.formatErrorMessage(error)}`,
    );
    return { servedStaticRoot: null, shouldLaunch: true, cleanup };
  }
}
