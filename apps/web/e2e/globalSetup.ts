import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, symlinkSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const WEB_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const OUTPUT_DIR = resolve(WEB_DIR, ".playwright/electron-e2e");
const OUTPUT_PATH = resolve(OUTPUT_DIR, "visibleBrowserMain.cjs");
const ANNOTATION_PRELOAD_OUTPUT_PATH = resolve(OUTPUT_DIR, "browserAnnotationGuestPreload.cjs");
const INLINE_VISUAL_OUTPUT_PATH = resolve(OUTPUT_DIR, "inlineVisualMain.cjs");

export default function globalSetup(): () => void {
  mkdirSync(OUTPUT_DIR, { recursive: true });
  // The desktop sources load `betterwright` lazily with `import()`. ESM resolution ignores the
  // `module.paths` banner below, so give the bundles a desktop `node_modules` next to them.
  const desktopNodeModules = resolve(WEB_DIR, "../desktop/node_modules");
  const bundleNodeModules = resolve(OUTPUT_DIR, "node_modules");
  rmSync(bundleNodeModules, { recursive: true, force: true });
  symlinkSync(desktopNodeModules, bundleNodeModules, "junction");
  execFileSync(
    "bun",
    [
      "build",
      "e2e/fixtures/visibleBrowserMain.ts",
      "--target=node",
      "--format=cjs",
      `--outfile=${OUTPUT_PATH}`,
      "--external=electron",
      "--external=betterwright",
      `--banner=module.paths.unshift(${JSON.stringify(resolve(WEB_DIR, "../desktop/node_modules"))});`,
    ],
    { cwd: WEB_DIR, stdio: "inherit" },
  );
  execFileSync(
    "bun",
    [
      "build",
      "../desktop/src/browserAnnotations/guestPreload.ts",
      "--target=node",
      "--format=cjs",
      `--outfile=${ANNOTATION_PRELOAD_OUTPUT_PATH}`,
      "--external=electron",
    ],
    { cwd: WEB_DIR, stdio: "inherit" },
  );
  execFileSync(
    "bun",
    [
      "build",
      "e2e/fixtures/inlineVisualMain.ts",
      "--target=node",
      "--format=cjs",
      `--outfile=${INLINE_VISUAL_OUTPUT_PATH}`,
      "--external=electron",
    ],
    { cwd: WEB_DIR, stdio: "inherit" },
  );
  process.env.SYNARA_E2E_ELECTRON_MAIN = OUTPUT_PATH;
  process.env.SYNARA_E2E_INLINE_VISUAL_MAIN = INLINE_VISUAL_OUTPUT_PATH;
  process.env.SYNARA_E2E_BROWSER_ANNOTATION_PRELOAD = ANNOTATION_PRELOAD_OUTPUT_PATH;
  return () => rmSync(OUTPUT_DIR, { recursive: true, force: true });
}
