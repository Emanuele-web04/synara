// FILE: tsdown.config.ts
// Purpose: Builds Electron main/preload code and controls diagnostic source maps.
// Layer: Desktop build config
// Depends on: tsdown.

import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

import { defineConfig } from "tsdown";

const sourcemapEnv = process.env.SYNARA_DESKTOP_SOURCEMAP?.trim().toLowerCase();
const buildSourcemap = sourcemapEnv === "1" || sourcemapEnv === "true";
const windowsUpdaterPublisher = process.env.AZURE_TRUSTED_SIGNING_SUBJECT_DN?.trim() ?? "";
const configuredStableAccountUrl = process.env.SYNARA_STABLE_ACCOUNT_URL?.trim();
const stableAccountUrl = configuredStableAccountUrl ? URL.parse(configuredStableAccountUrl) : null;
if (
  configuredStableAccountUrl &&
  (!stableAccountUrl ||
    stableAccountUrl.protocol !== "https:" ||
    stableAccountUrl.username ||
    stableAccountUrl.password ||
    stableAccountUrl.pathname !== "/" ||
    stableAccountUrl.search ||
    stableAccountUrl.hash)
) {
  throw new Error("SYNARA_STABLE_ACCOUNT_URL must be an HTTPS account API origin.");
}
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const migrationRuntimeSource = fs.readFileSync(
  path.join(repoRoot, "apps/server/src/persistence/Migrations.ts"),
  "utf8",
);
const migrationRuntimeSourceDigest = createHash("sha256")
  .update(migrationRuntimeSource, "utf8")
  .digest("hex");

// Effect and its pure-JS dependencies are bundled into main.js: loading Effect
// file-by-file adds ~270 CJS module loads (~85 ms) on every desktop launch, and
// bundling lets unused Effect submodules tree-shake out. Safe because nothing
// left external in desktop node_modules imports Effect at runtime.
const BUNDLED_RUNTIME_PACKAGES = ["effect", "@standard-schema/spec", "fast-check", "pure-rand"];

function isBundledRuntimePackage(id: string): boolean {
  return BUNDLED_RUNTIME_PACKAGES.some((name) => id === name || id.startsWith(`${name}/`));
}

const shared = {
  format: "cjs" as const,
  outDir: "dist-electron",
  minify: true,
  sourcemap: buildSourcemap,
  outExtensions: () => ({ js: ".js" }),
};

export default defineConfig([
  {
    ...shared,
    entry: ["src/main.ts"],
    clean: true,
    // Electron exposes this builtin only at runtime; keeping it external avoids
    // asking Rolldown to resolve a package that intentionally does not exist.
    external: ["original-fs"],
    // `effect` imports `yaml` in ConfigProvider; its bindings are tree-shaken out,
    // so mark the unused external side-effect-free rather than keeping a dead require.
    treeshake: {
      moduleSideEffects: [{ test: /^yaml$/u, external: true, sideEffects: false }],
    },
    define: {
      __SYNARA_WINDOWS_UPDATER_PUBLISHER__: JSON.stringify(windowsUpdaterPublisher),
      __SYNARA_STABLE_ACCOUNT_URL__: JSON.stringify(stableAccountUrl?.origin ?? ""),
      __SYNARA_MIGRATION_RUNTIME_SOURCE_DIGEST__: JSON.stringify(migrationRuntimeSourceDigest),
    },
    noExternal: (id) => id.startsWith("@synara/") || isBundledRuntimePackage(id),
    inlineOnly: false,
  },
  {
    ...shared,
    entry: ["src/preload.ts"],
  },
  {
    ...shared,
    entry: ["src/browserAnnotations/guestPreload.ts"],
  },
  {
    ...shared,
    // The cross-platform driver host, deployable to a Windows/Linux target:
    // `node dist-electron/cuaDriverHostStandalone.js --driver <path>`. It
    // must bundle the shared protocol (no node_modules on the target).
    entry: ["src/cuaDriverHostStandalone.ts"],
    noExternal: (id) => id.startsWith("@synara/"),
  },
]);
