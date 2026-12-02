import { linkSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { minifyStagedDesktopDependencies } from "./desktop-stage-minify.ts";

const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "synara-stage-minify-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("minifyStagedDesktopDependencies", () => {
  it("minifies targeted staged JS bundles while preserving runtime behavior", () => {
    const stageDir = createTempDir();
    const targetRel = "node_modules/sample/bundle.js";
    const targetPath = join(stageDir, targetRel);
    mkdirSync(dirname(targetPath), { recursive: true });
    writeFileSync(
      targetPath,
      [
        "// Long verbose header comment that should be stripped by minification",
        "function namedHelperFunction(firstInputValue, secondInputValue) {",
        "  const intermediateResult = firstInputValue + secondInputValue;",
        "  return intermediateResult * 2;",
        "}",
        "module.exports = { namedHelperFunction };",
      ].join("\n"),
      "utf8",
    );

    const summary = minifyStagedDesktopDependencies(stageDir, {
      targets: [{ relativePath: targetRel, mangle: { keepNames: true } }],
    });

    expect(summary.skipped).toBe(false);
    expect(summary.entries).toHaveLength(1);
    expect(summary.totalSavedBytes).toBeGreaterThan(0);

    const req = createRequire(import.meta.url);
    const loaded = req(targetPath) as { namedHelperFunction: (a: number, b: number) => number };
    expect(loaded.namedHelperFunction(3, 4)).toBe(14);
    expect(loaded.namedHelperFunction.name).toBe("namedHelperFunction");
  });

  it("skips minification in diagnostic builds", () => {
    const stageDir = createTempDir();
    const targetRel = "node_modules/sample/bundle.js";
    const targetPath = join(stageDir, targetRel);
    mkdirSync(dirname(targetPath), { recursive: true });
    const original = "// comment\nexport const value = 1 + 2;\n";
    writeFileSync(targetPath, original, "utf8");

    const summary = minifyStagedDesktopDependencies(stageDir, {
      diagnostics: true,
      targets: [{ relativePath: targetRel, mangle: true }],
    });

    expect(summary.skipped).toBe(true);
    expect(summary.entries).toHaveLength(0);
    expect(readFileSync(targetPath, "utf8")).toBe(original);
  });

  it("replaces hardlinked files atomically without mutating the source inode", () => {
    const cacheDir = createTempDir();
    const stageDir = createTempDir();
    const cacheFile = join(cacheDir, "cached.js");
    const original =
      "// verbose comment\nfunction computeValue(alpha, beta) { return alpha + beta; }\nmodule.exports = { computeValue };\n";
    writeFileSync(cacheFile, original, "utf8");

    const targetRel = "node_modules/sample/bundle.js";
    const targetPath = join(stageDir, targetRel);
    mkdirSync(dirname(targetPath), { recursive: true });
    linkSync(cacheFile, targetPath);

    const summary = minifyStagedDesktopDependencies(stageDir, {
      targets: [{ relativePath: targetRel, mangle: true }],
    });

    expect(summary.totalSavedBytes).toBeGreaterThan(0);
    expect(readFileSync(cacheFile, "utf8")).toBe(original);
    expect(readFileSync(targetPath, "utf8").length).toBeLessThan(original.length);
  });

  it("ignores missing target files cleanly", () => {
    const stageDir = createTempDir();
    const summary = minifyStagedDesktopDependencies(stageDir, {
      targets: [{ relativePath: "node_modules/missing/file.js", mangle: true }],
    });
    expect(summary.skipped).toBe(false);
    expect(summary.entries).toHaveLength(0);
    expect(summary.totalSavedBytes).toBe(0);
  });
});
