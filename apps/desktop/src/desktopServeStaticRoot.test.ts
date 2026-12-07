import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { ensureStaticSnapshot } from "@synara/shared/staticSnapshot";
import { describe, expect, it, vi } from "vitest";

import { BundleChangedDuringStartupError } from "./bundleSwapDetection";
import { prepareDesktopServeStaticRoot } from "./desktopServeStaticRoot";

const signature = { size: 10, mtimeMs: 20, inode: 30 };

function prepare(input: {
  readonly configuredStaticDir?: string | undefined;
  readonly resolveServedStaticRoot: Parameters<
    typeof prepareDesktopServeStaticRoot
  >[0]["resolveServedStaticRoot"];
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

    expect(result).toMatchObject({ servedStaticRoot: root, shouldLaunch: true });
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

    expect(result).toMatchObject({ servedStaticRoot: null, shouldLaunch: false });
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

    expect(result).toMatchObject({ servedStaticRoot: null, shouldLaunch: true });
    expect(onBundleChanged).not.toHaveBeenCalled();
    expect(onWarning).toHaveBeenCalledWith(
      "[desktop] Failed to prepare static asset snapshot for serve: disk full",
    );
  });

  it("keeps live GUI and serve generations independent and cleans up only its own files", () => {
    const fixture = mkdtempSync(join(tmpdir(), "synara-serve-static-test-"));
    const guiCache = join(fixture, "gui");
    const cleanup: Array<() => void> = [];
    function makeGeneration(signature: string) {
      const sourceDir = join(fixture, signature);
      mkdirSync(sourceDir);
      writeFileSync(join(sourceDir, "index.html"), signature);
      return (cacheRoot: string) => ensureStaticSnapshot({ sourceDir, cacheRoot, signature });
    }

    try {
      const gui = makeGeneration("gui-generation")(guiCache);
      const startServe = (signature: string) => {
        const materialize = makeGeneration(signature);
        const { result } = prepare({
          resolveServedStaticRoot: (snapshotCacheRoot) => ({
            ...materialize(snapshotCacheRoot?.() ?? guiCache),
            snapshotted: true,
          }),
        });
        if (result.cleanup) cleanup.push(result.cleanup);
        expect(result.shouldLaunch).toBe(true);
        return result;
      };
      const first = startServe("first-serve-generation");
      const second = startServe("second-serve-generation");
      for (const [asset, generation] of [
        [gui, "gui-generation"],
        [first.servedStaticRoot!, "first-serve-generation"],
        [second.servedStaticRoot!, "second-serve-generation"],
      ] as const) {
        expect(readFileSync(join(asset.dir, "index.html"), "utf8")).toBe(generation);
      }

      first.cleanup();
      expect(existsSync(first.servedStaticRoot!.dir)).toBe(false);
      expect(existsSync(second.servedStaticRoot!.dir)).toBe(true);
      expect(existsSync(gui.dir)).toBe(true);
    } finally {
      for (const dispose of cleanup) dispose();
      rmSync(fixture, { recursive: true, force: true });
    }
  });

  it("does not prepare a snapshot when the operator explicitly configured static assets", () => {
    const resolveServedStaticRoot = vi.fn(() => ({ dir: "/unused", snapshotted: true }));
    const { result } = prepare({
      configuredStaticDir: "/custom/static",
      resolveServedStaticRoot,
    });

    expect(result).toMatchObject({ servedStaticRoot: null, shouldLaunch: true });
    expect(resolveServedStaticRoot).not.toHaveBeenCalled();
  });
});
