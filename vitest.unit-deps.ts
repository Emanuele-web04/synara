// A module in the pre-bundled set must never also load from source: two copies hold separate module state (as with uiLocale).
import fs from "node:fs";
import path from "node:path";
import type { Plugin } from "vitest/config";

const repoRoot = import.meta.dirname;

const webRoots = [
  "apps/web/src",
  "apps/web/scripts",
  "packages/shared/src",
  "packages/profile-ui/src",
];
const serverRoots = [
  "apps/server/src",
  "apps/server/scripts",
  "apps/server/perf",
  "apps/server/integration",
  "apps/desktop/src",
  "apps/web/src",
  "packages/shared/src",
];

export const BUNDLED_DEPS_GUARD_ENV = "SYNARA_BUNDLED_DEPS_GUARD";

const guardedSpecifier = /^(?:effect|@effect\/[^/]+|@synara\/contracts)(?:\/|$)|\/contracts\/src\//;
const sourceBesideBundle =
  /\/packages\/contracts\/src\/|\/node_modules\/(?:\.bun\/[^/]+\/node_modules\/)?(?:effect|@effect\/[^/]+)\//;
const effectSpecifier =
  /(?:\bfrom|\bimport|\()\s*["']((?:effect|@effect\/[\w-]+)(?:\/[\w./-]+)?)["']/g;
const sourceFile = /\.(?:[cm]?[jt]sx?)$/;

export function contractsEntries(): string[] {
  const manifest = JSON.parse(
    fs.readFileSync(path.join(repoRoot, "packages/contracts/package.json"), "utf8"),
  ) as { exports: Record<string, unknown> };
  return Object.keys(manifest.exports)
    .map((key) => (key === "." ? "@synara/contracts" : `@synara/contracts/${key.slice(2)}`))
    .toSorted();
}

export function effectEntriesInUse(
  roots: readonly string[] = webRoots,
  includeScoped = false,
): string[] {
  const found = new Set<string>(["effect"]);
  for (const root of roots) {
    const dir = path.resolve(repoRoot, root);
    if (!fs.existsSync(dir)) continue;
    for (const entry of fs.readdirSync(dir, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile() || !sourceFile.test(entry.name)) continue;
      const text = fs.readFileSync(path.join(entry.parentPath, entry.name), "utf8");
      if (!text.includes("effect")) continue;
      for (const match of text.matchAll(effectSpecifier)) {
        const name = match[1]!;
        if (includeScoped || !name.startsWith("@")) found.add(name);
      }
    }
  }
  return [...found].toSorted();
}

export function bundledDepsOptimizer(project: "web" | "server" = "web") {
  const server = project === "server";
  return {
    enabled: true,
    // Vite's optimizer hash does not cover linked workspace source, so a reused bundle could serve stale contracts.
    force: true,
    include: [
      ...effectEntriesInUse(server ? serverRoots : webRoots, server),
      ...contractsEntries(),
    ],
    // Node must not bundle Bun's SQLite built-in; keep the server's undici separate from the one @effect/platform-node uses.
    ...(server ? { exclude: ["bun:sqlite", "undici"] } : {}),
  };
}

export function loadsFromSourceBesideBundle(resolvedId: string): boolean {
  return sourceBesideBundle.test(resolvedId.replaceAll("\\", "/"));
}

export function withoutVersionQuery(id: string): string {
  return id.replace(/[?&]v=[\w-]+$/, "").replace(/\?v=[\w-]+&/, "?");
}

export function bundledDepsGuard(): Plugin {
  return {
    name: "synara:bundled-deps-guard",
    enforce: "pre",
    resolveId: {
      filter: { id: guardedSpecifier },
      async handler(source, importer, options) {
        const resolved = await this.resolve(source, importer, { ...options, skipSelf: true });
        if (!resolved) return null;
        if (loadsFromSourceBesideBundle(resolved.id)) {
          throw new Error(
            `${source} (imported by ${importer ?? "a test"}) resolves to ${resolved.id}, ` +
              "beside the pre-bundled Effect and @synara/contracts. A second copy would hold " +
              "separate module state. Import it through a bundled entry, or make " +
              "vitest.unit-deps.ts include it.",
          );
        }
        // Bundle files import each other without Vite's `?v=` query; keeping it loads a shared entry a second time under that URL.
        return { ...resolved, id: withoutVersionQuery(resolved.id) };
      },
    },
  };
}
