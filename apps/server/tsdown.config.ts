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

// Only `dependencies` ship unbundled; keep one only if it must be a real file and does not import Effect.

export default defineConfig({
  entry: {
    index: "src/cliEntry.ts",
    serverRuntime: "src/index.ts",
    restoreMigrationBackup: "src/restoreMigrationBackup.ts",
    compactDatabase: "src/compactDatabase.ts",
    runtimeDependencySmoke: "src/runtimeDependencySmoke.ts",
    editorDiscoveryWorker: "src/editorDiscoveryWorker.ts",
    languageWorker: "src/editor/languageWorker.ts",
  },
  format: ["esm"],
  outDir: "dist",
  // Bun builtins resolve only under Bun (MigrationBackup.ts guards them); the Pi SDK is resolved at runtime from the user's pi CLI install.
  external: [/^bun:/u, /^@earendil-works\//u],
  minify: true,
  sourcemap: buildSourcemap,
  // `effect` imports `yaml`; because yaml stays external, Rolldown would keep a dead import on the cold boot path (~13ms). yaml is pure.
  treeshake: {
    moduleSideEffects: [{ test: /^yaml$/u, external: true, sideEffects: false }],
  },
  define: {
    // Direct tsdown builds skip the renderer and dispatch all flags to the real command tree.
    __SYNARA_CLI_OUTPUT__: JSON.stringify(
      JSON.parse(process.env.SYNARA_BUILD_CLI_OUTPUT ?? "null"),
    ),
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
