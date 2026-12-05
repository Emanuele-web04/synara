// FILE: desktopServeStaticRoot.ts
// Purpose: Resolves static assets for `synara serve` without weakening packaged bundle integrity.
// Layer: Desktop process startup helper
// Depends on: desktop bundle-swap detection.

import { BundleChangedDuringStartupError } from "./bundleSwapDetection";

export interface ServedStaticRoot {
  readonly dir: string;
  /** True when serving a real-disk snapshot instead of reading through the asar. */
  readonly snapshotted: boolean;
}

export interface PrepareDesktopServeStaticRootInput {
  readonly configuredStaticDir: string | undefined;
  readonly resolveServedStaticRoot: () => ServedStaticRoot | null;
  readonly onBundleChanged: (error: BundleChangedDuringStartupError) => void;
  readonly onWarning: (message: string) => void;
  readonly formatErrorMessage: (error: unknown) => string;
}

export function prepareDesktopServeStaticRoot(input: PrepareDesktopServeStaticRootInput): {
  readonly servedStaticRoot: ServedStaticRoot | null;
  readonly shouldLaunch: boolean;
} {
  if (input.configuredStaticDir?.trim()) {
    return { servedStaticRoot: null, shouldLaunch: true };
  }

  try {
    return { servedStaticRoot: input.resolveServedStaticRoot(), shouldLaunch: true };
  } catch (error) {
    if (error instanceof BundleChangedDuringStartupError) {
      input.onBundleChanged(error);
      return { servedStaticRoot: null, shouldLaunch: false };
    }
    input.onWarning(
      `[desktop] Failed to prepare static asset snapshot for serve: ${input.formatErrorMessage(error)}`,
    );
    return { servedStaticRoot: null, shouldLaunch: true };
  }
}
