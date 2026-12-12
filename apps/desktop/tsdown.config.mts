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
// The API issuer bound to SYNARA_STABLE_ACCOUNT_URL when the service moved to
// that address but kept its issuer; stored sign-ins and pairings name it.
const configuredStableAccountIssuer = process.env.SYNARA_STABLE_ACCOUNT_ISSUER?.trim();
const stableAccountIssuer = configuredStableAccountIssuer
  ? URL.parse(configuredStableAccountIssuer.replace(/\/+$/, ""))
  : null;
if (
  configuredStableAccountIssuer &&
  (!stableAccountUrl ||
    !stableAccountIssuer ||
    stableAccountIssuer.protocol !== "https:" ||
    stableAccountIssuer.username ||
    stableAccountIssuer.password ||
    stableAccountIssuer.pathname !== "/api/v1" ||
    stableAccountIssuer.search ||
    stableAccountIssuer.hash)
) {
  throw new Error(
    "SYNARA_STABLE_ACCOUNT_ISSUER must be an HTTPS `<origin>/api/v1` issuer and needs SYNARA_STABLE_ACCOUNT_URL.",
  );
}
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const migrationRuntimeSource = fs.readFileSync(
  path.join(repoRoot, "apps/server/src/persistence/Migrations.ts"),
  "utf8",
);
const migrationRuntimeSourceDigest = createHash("sha256")
  .update(migrationRuntimeSource, "utf8")
  .digest("hex");

// Only package.json `dependencies` stay external and ship in app.asar (betterwright,
// electron-updater, undici, ws: none imports Effect or i18next). Everything else,
// including Effect and i18next, is bundled, which also removes ~150 module loads
// from Electron main startup.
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
    // The contracts index only re-exports symbols. Skip unrelated schema
    // initialization before Electron can start the backend and open a window.
    treeshake: {
      moduleSideEffects: [
        { test: /[/\\]packages[/\\]contracts[/\\]src[/\\]index\.ts$/u, sideEffects: false },
      ],
    },
    define: {
      // Effect's ConfigProvider reads import.meta; CommonJS has none, which
      // Rolldown would otherwise warn about while emitting the same `{}`.
      "import.meta": "{}",
      __SYNARA_WINDOWS_UPDATER_PUBLISHER__: JSON.stringify(windowsUpdaterPublisher),
      __SYNARA_STABLE_ACCOUNT_URL__: JSON.stringify(stableAccountUrl?.origin ?? ""),
      __SYNARA_STABLE_ACCOUNT_ISSUER__: JSON.stringify(
        stableAccountIssuer ? `${stableAccountIssuer.origin}/api/v1` : "",
      ),
      __SYNARA_MIGRATION_RUNTIME_SOURCE_DIGEST__: JSON.stringify(migrationRuntimeSourceDigest),
    },
    noExternal: (id) => id.startsWith("@synara/"),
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
    inlineOnly: false,
  },
]);
