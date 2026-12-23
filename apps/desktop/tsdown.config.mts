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

// Only package.json `dependencies` stay external; bundling the rest removes ~150 module loads from Electron main startup.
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
    plugins: [
      {
        name: "synara-native-translation-sources",
        // The shared manifest also contains thousands of renderer-only hashes.
        transform: {
          filter: { id: /[/\\]locales[/\\]translated-source\.json$/ },
          handler(code) {
            const hashes = JSON.parse(code) as Record<string, string>;
            return JSON.stringify(
              Object.fromEntries(
                Object.entries(hashes).filter(([id]) => id.startsWith("desktop:")),
              ),
            );
          },
        },
      },
    ],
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
    entry: ["src/cuaDriverHostStandalone.ts"],
    noExternal: (id) => id.startsWith("@synara/"),
    inlineOnly: false,
  },
]);
