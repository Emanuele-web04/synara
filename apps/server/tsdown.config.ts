// FILE: tsdown.config.ts
// Purpose: Builds the Synara server CLI and controls diagnostic source maps.
// Layer: Server build config
// Depends on: tsdown.

import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

import { buildArtifactReact } from "./scripts/buildArtifactReact.ts";
import { defineConfig } from "tsdown";

const sourcemapEnv = process.env.SYNARA_SERVER_SOURCEMAP?.trim().toLowerCase();
const buildSourcemap = sourcemapEnv === "1" || sourcemapEnv === "true";
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const migrationRuntimeSource = fs.readFileSync(
  path.join(repoRoot, "apps/server/src/persistence/Migrations.ts"),
  "utf8",
);
const migrationRuntimeSourceDigest = createHash("sha256")
  .update(migrationRuntimeSource, "utf8")
  .digest("hex");

// package.json is the single source of truth for what ships unbundled. tsdown keeps
// `dependencies` external, and the desktop stage installs exactly those into
// app.asar; every devDependency (Effect, the MCP and ACP SDKs, zod, x509, parse5,
// jose, ...) is bundled and tree-shaken, with dynamic imports kept as lazy chunks.
// Keep a package in `dependencies` only when it must stay a real file: native
// addons (node-pty), shipped helper binaries (open's xdg-open), files read at
// runtime (typescript's lib.*.d.ts, the Claude SDK resolved for a child process),
// singletons shared with desktop (undici, ws), or lazy loads kept off cold boot
// (yaml). None of them imports Effect; a second Effect copy would break service
// identity, so a new external dependency must not either.

export default defineConfig({
  entry: {
    index: "src/index.ts",
    restoreMigrationBackup: "src/restoreMigrationBackup.ts",
    compactDatabase: "src/compactDatabase.ts",
    runtimeDependencySmoke: "src/runtimeDependencySmoke.ts",
    editorDiscoveryWorker: "src/editorDiscoveryWorker.ts",
    languageWorker: "src/editor/languageWorker.ts",
  },
  format: ["esm"],
  outDir: "dist",
  // Bun builtins only resolve at runtime under Bun; MigrationBackup.ts guards
  // the import behind a `process.versions.bun` check.
  // The Pi SDK stays out of the bundle: the provider resolves it from the
  // user's `pi` CLI install at runtime (piSdkImports.ts).
  external: [/^bun:/u, /^@earendil-works\//u],
  minify: true,
  sourcemap: buildSourcemap,
  // `effect` imports `yaml` in ConfigProvider; its bindings are tree-shaken out,
  // but because `yaml` stays external, Rolldown would otherwise preserve a dead
  // `import "yaml"` side-effect on the cold boot path (~13ms). `yaml` is pure.
  treeshake: {
    moduleSideEffects: [{ test: /^yaml$/u, external: true, sideEffects: false }],
  },
  define: {
    __SYNARA_ARTIFACT_REACT__: JSON.stringify(buildArtifactReact()),
    __SYNARA_MIGRATION_RUNTIME_SOURCE_DIGEST__: JSON.stringify(migrationRuntimeSourceDigest),
  },
  clean: true,
  noExternal: (id) => id.startsWith("@synara/"),
  inlineOnly: false,
  banner: {
    js: "#!/usr/bin/env node\n",
  },
});
