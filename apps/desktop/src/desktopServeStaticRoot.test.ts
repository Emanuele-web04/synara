import { describe, expect, it, vi } from "vitest";

import { BundleChangedDuringStartupError } from "./bundleSwapDetection";
import { prepareDesktopServeStaticRoot } from "./desktopServeStaticRoot";

const signature = { size: 10, mtimeMs: 20, inode: 30 };

function prepare(input: {
  readonly configuredStaticDir?: string | undefined;
  readonly resolveServedStaticRoot: () => { dir: string; snapshotted: boolean } | null;
}) {
  const onBundleChanged = vi.fn();
  const onWarning = vi.fn();
  const result = prepareDesktopServeStaticRoot({
    configuredStaticDir: input.configuredStaticDir,
    resolveServedStaticRoot: input.resolveServedStaticRoot,
    onBundleChanged,
    onWarning,
    formatErrorMessage: (error) => (error instanceof Error ? error.message : String(error)),
  });
  return { result, onBundleChanged, onWarning };
}

describe("prepareDesktopServeStaticRoot", () => {
  it("uses the served static root when snapshot preparation succeeds", () => {
    const root = { dir: "/snapshot/static", snapshotted: true };
    const { result, onBundleChanged, onWarning } = prepare({
      configuredStaticDir: undefined,
      resolveServedStaticRoot: () => root,
    });

    expect(result).toEqual({ servedStaticRoot: root, shouldLaunch: true });
    expect(onBundleChanged).not.toHaveBeenCalled();
    expect(onWarning).not.toHaveBeenCalled();
  });

  it("fails closed instead of serving mutable assets after a bundle change", () => {
    const error = new BundleChangedDuringStartupError({
      bundlePath: "/Applications/Synara.app/Contents/Resources/app.asar",
      baseline: signature,
      current: { ...signature, inode: 31 },
    });
    const { result, onBundleChanged, onWarning } = prepare({
      configuredStaticDir: undefined,
      resolveServedStaticRoot: () => {
        throw error;
      },
    });

    expect(result).toEqual({ servedStaticRoot: null, shouldLaunch: false });
    expect(onBundleChanged).toHaveBeenCalledWith(error);
    expect(onWarning).not.toHaveBeenCalled();
  });

  it("keeps ordinary snapshot I/O failures as a warning fallback", () => {
    const { result, onBundleChanged, onWarning } = prepare({
      configuredStaticDir: undefined,
      resolveServedStaticRoot: () => {
        throw new Error("disk full");
      },
    });

    expect(result).toEqual({ servedStaticRoot: null, shouldLaunch: true });
    expect(onBundleChanged).not.toHaveBeenCalled();
    expect(onWarning).toHaveBeenCalledWith(
      "[desktop] Failed to prepare static asset snapshot for serve: disk full",
    );
  });

  it("does not prepare a snapshot when the operator explicitly configured static assets", () => {
    const resolveServedStaticRoot = vi.fn(() => ({ dir: "/unused", snapshotted: true }));
    const { result } = prepare({
      configuredStaticDir: "/custom/static",
      resolveServedStaticRoot,
    });

    expect(result).toEqual({ servedStaticRoot: null, shouldLaunch: true });
    expect(resolveServedStaticRoot).not.toHaveBeenCalled();
  });
});
