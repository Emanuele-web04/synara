import fs from "node:fs/promises";
import path from "node:path";
import zlib from "node:zlib";
import { promisify } from "node:util";
import { currentTranslations } from "@synara/shared/translationSource";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { tanstackRouter } from "@tanstack/router-plugin/vite";
import { defineConfig, type Plugin } from "vite";
import pkg from "./package.json" with { type: "json" };
import { bootChunkGroups } from "./scripts/boot-chunk-groups";
import { listFiles, pruneProductionIcons } from "./scripts/production-assets";

const port = Number(process.env.PORT ?? 5733);
const sourcemapEnv = process.env.SYNARA_WEB_SOURCEMAP?.trim().toLowerCase();

const buildSourcemap =
  sourcemapEnv === "1" || sourcemapEnv === "true"
    ? true
    : sourcemapEnv === "hidden"
      ? "hidden"
      : false;

const USED_SHIKI_THEMES = new Set(["github-light", "github-dark"]);
const USED_PIERRE_THEMES = new Set(["pierre-light", "pierre-dark"]);
const PRUNED_SHIKI_THEME_ID = "\0synara-pruned-shiki-theme";

// Stub the 60+ unused Shiki and @pierre/theme variant chunks referenced behind dynamic imports so dist/assets omits them.
function pruneUnusedShikiThemesPlugin(): Plugin {
  return {
    name: "synara-prune-unused-shiki-themes",
    apply: "build",
    enforce: "pre",
    resolveId: {
      filter: { id: /^(?:@shikijs\/themes|shiki\/themes|@pierre\/theme)\// },
      handler(source) {
        const shikiMatch = /^(?:@shikijs\/themes|shiki\/themes)\/([^/]+)$/.exec(source);
        if (shikiMatch?.[1] && !USED_SHIKI_THEMES.has(shikiMatch[1])) {
          return PRUNED_SHIKI_THEME_ID;
        }
        const pierreMatch = /^@pierre\/theme\/([^/]+)$/.exec(source);
        if (pierreMatch?.[1] && !USED_PIERRE_THEMES.has(pierreMatch[1])) {
          return PRUNED_SHIKI_THEME_ID;
        }
        return null;
      },
    },
    load: {
      filter: { id: /^\0synara-pruned-shiki-theme$/ },
      handler() {
        return "export default undefined;";
      },
    },
  };
}

// Electron and supported browsers load woff2 natively; strip woff and ttf fallbacks so Vite skips 40 unused font files (~0.8 MB).
function katexWoff2OnlyPlugin(): Plugin {
  return {
    name: "synara-katex-woff2-only",
    apply: "build",
    enforce: "pre",
    transform: {
      filter: { id: /katex(?:\.min)?\.css/ },
      handler(code, id) {
        const normalized = id.replaceAll("\\", "/").split("?")[0] ?? "";
        if (!/\/katex\/dist\/katex(?:\.min)?\.css$/.test(normalized)) {
          return null;
        }
        const next = code.replace(
          /,url\(fonts\/KaTeX_[^)]+\.woff\)\s*format\("woff"\),url\(fonts\/KaTeX_[^)]+\.ttf\)\s*format\("truetype"\)/g,
          "",
        );
        return next === code ? null : { code: next, map: null };
      },
    },
  };
}

// Prune before compression. closeBundle hooks are parallel by default;
// enforce: "post" alone does not make the asynchronous compression hook wait.
function centralIconPrunePlugin(): Plugin {
  let resolvedRoot = process.cwd();
  let resolvedOutDir = "dist";
  return {
    name: "synara-central-icon-prune",
    apply: "build",
    configResolved(config) {
      resolvedRoot = config.root;
      resolvedOutDir = path.resolve(config.root, config.build.outDir);
    },
    closeBundle: {
      order: "pre",
      sequential: true,
      async handler() {
        await pruneProductionIcons(path.join(resolvedRoot, "public"), resolvedOutDir, [
          path.join(resolvedRoot, "src"),
          path.resolve(resolvedRoot, "../../packages/contracts/src"),
          path.resolve(resolvedRoot, "../../packages/shared/src"),
        ]);
        // MSW is used by the dev-served browser tests, never the production app.
        await Promise.all(
          ["", ".gz", ".br"].map((suffix) =>
            fs.rm(path.join(resolvedOutDir, `mockServiceWorker.js${suffix}`), { force: true }),
          ),
        );
      },
    },
  };
}

const gzip = promisify(zlib.gzip);
const brotliCompress = promisify(zlib.brotliCompress);

const PRECOMPRESS_EXTENSIONS = new Set([".js", ".mjs", ".css", ".html", ".svg", ".json", ".map"]);
const PRECOMPRESS_MIN_BYTES = 1024;

// Remove stale sidecars instead of skipping: partial or watch builds would otherwise serve a stale compressed body.
const removeStale = (sidecarPath: string) => fs.rm(sidecarPath, { force: true });

function precompressPlugin(): Plugin {
  let resolvedOutDir = "dist";
  return {
    name: "synara-precompress",
    apply: "build",
    // Run after central-icon pruning so removed files don't get sidecars.
    enforce: "post",
    configResolved(config) {
      resolvedOutDir = path.resolve(config.root, config.build.outDir);
    },
    async closeBundle() {
      const files = (await listFiles(resolvedOutDir)).filter((file) =>
        PRECOMPRESS_EXTENSIONS.has(path.extname(file)),
      );
      // Write a temp file and rename: a watch-build server could otherwise read a truncated sidecar; rename is atomic.
      let tempSequence = 0;
      const writeSidecarAtomically = async (sidecarPath: string, data: Buffer) => {
        // Unique per write so concurrent builds against one outDir cannot
        // clobber each other's staging file.
        tempSequence += 1;
        const tempPath = `${sidecarPath}.${process.pid}.${tempSequence}.tmp`;
        await fs.writeFile(tempPath, data);
        await fs.rename(tempPath, sidecarPath);
      };
      let sidecarCount = 0;
      await Promise.all(
        files.map(async (file) => {
          const source = await fs.readFile(file);
          if (source.byteLength < PRECOMPRESS_MIN_BYTES) {
            await Promise.all([removeStale(`${file}.gz`), removeStale(`${file}.br`)]);
            return;
          }
          const brotliQuality =
            source.byteLength < 16 * 1024 ? 9 : zlib.constants.BROTLI_MAX_QUALITY;
          const [gzipped, brotlied] = await Promise.all([
            gzip(source, { level: zlib.constants.Z_BEST_COMPRESSION }),
            brotliCompress(source, {
              params: {
                [zlib.constants.BROTLI_PARAM_QUALITY]: brotliQuality,
                [zlib.constants.BROTLI_PARAM_SIZE_HINT]: source.byteLength,
              },
            }),
          ]);
          await Promise.all([
            gzipped.byteLength < source.byteLength
              ? writeSidecarAtomically(`${file}.gz`, gzipped)
              : removeStale(`${file}.gz`),
            brotlied.byteLength < source.byteLength
              ? writeSidecarAtomically(`${file}.br`, brotlied)
              : removeStale(`${file}.br`),
          ]);
          sidecarCount += 1;
        }),
      );
      console.info(`[precompress] emitted gzip+brotli sidecars for ${sidecarCount} files.`);
    },
  };
}

const BOOT_STEPS = [
  { name: "boot-warmup-css", root: "src/bootWarmupCss.ts" },
  { name: "boot-warmup-core", root: "src/bootWarmupCore.ts" },
  { name: "boot-warmup-router", root: "src/bootWarmupRouter.ts" },
  { name: "boot-main", root: "src/main.tsx" },
  { name: "boot-chat", root: "src/routes/_chat.tsx?tsr-split=component" },
  { name: "boot-thread", root: "src/routes/_chat.$threadId.tsx?tsr-split=component" },
] as const;

function bootPreloadManifestPlugin(): Plugin {
  let normalizedBase = "/";
  return {
    name: "synara-boot-preload-manifest",
    apply: "build",
    configResolved(config) {
      normalizedBase = config.base.endsWith("/") ? config.base : `${config.base}/`;
    },
    transformIndexHtml: {
      order: "post",
      handler(_html, ctx) {
        if (!ctx.bundle) return;
        const js: string[] = [];
        const css: string[] = [];
        for (const fileName of Object.keys(ctx.bundle)) {
          if (
            /^assets\/(?:boot-(?:warmup|main|chat|thread)-|_chat\.index-|RestoreOrCreateChatRoute-).*\.js$/u.test(
              fileName,
            )
          ) {
            js.push(`${normalizedBase}${fileName}`);
          } else if (/^assets\/boot-(?:warmup|main|chat|thread)-.*\.css$/u.test(fileName)) {
            css.push(`${normalizedBase}${fileName}`);
          }
        }
        const stepRank = (asset: string): number => {
          if (asset.includes("/boot-warmup-")) return 0;
          if (asset.includes("/boot-main-")) return 1;
          if (asset.includes("/boot-chat-")) return 2;
          if (asset.includes("/_chat.index-") || asset.includes("/RestoreOrCreateChatRoute-")) {
            return 3;
          }
          return 4;
        };
        js.sort((a, b) => stepRank(a) - stepRank(b) || a.localeCompare(b));
        css.sort((a, b) => stepRank(a) - stepRank(b) || a.localeCompare(b));
        if (js.length === 0 && css.length === 0) return;
        return [
          {
            tag: "meta",
            attrs: {
              name: "synara-boot-preload",
              content: JSON.stringify({ js, css }),
            },
            injectTo: "head",
          },
        ];
      },
    },
  };
}

// Filter at build time so browsers never need the source hashes or crypto on the startup path.
function translatedCatalogsPlugin(): Plugin {
  return {
    name: "synara-translated-catalogs",
    enforce: "pre",
    transform: {
      filter: { id: /\/packages\/shared\/src\/locales\/[^/]+\/web\.json(?:\?|$)/ },
      async handler(code, id) {
        const directory = path.dirname(id.split("?")[0]!);
        const root = path.dirname(directory);
        const read = async (file: string) => {
          this.addWatchFile(file);
          return JSON.parse(await fs.readFile(file, "utf8")) as Record<string, string>;
        };
        const en = path.join(root, "en");
        const english = Object.fromEntries(
          await Promise.all(
            (await fs.readdir(en))
              .filter((file) => file.endsWith(".json") && file !== "desktop.json")
              .map(async (file) => [path.basename(file, ".json"), await read(path.join(en, file))]),
          ),
        );
        const translatedFrom = await read(path.join(root, "translated-source.json"));
        return {
          code: JSON.stringify(
            currentTranslations(
              english,
              path.basename(directory),
              JSON.parse(code),
              translatedFrom,
            ),
          ),
          map: null,
        };
      },
    },
  };
}

const devReactCompiler = /^(1|true)$/i.test(process.env.SYNARA_DEV_REACT_COMPILER?.trim() ?? "");

export default defineConfig(({ command, mode }) => ({
  plugins: [
    translatedCatalogsPlugin(),
    tanstackRouter({
      target: "react",
      autoCodeSplitting: true,
    }),
    react({ compiler: command === "build" || mode === "test" || devReactCompiler }),
    tailwindcss(),
    katexWoff2OnlyPlugin(),
    pruneUnusedShikiThemesPlugin(),
    bootPreloadManifestPlugin(),
    centralIconPrunePlugin(),
    precompressPlugin(),
  ],
  worker: {
    plugins: () => [pruneUnusedShikiThemesPlugin()],
  },
  optimizeDeps: {
    include: [
      "@pierre/diffs",
      "@pierre/diffs/react",
      "@pierre/diffs/worker/worker.js",
      "shiki/core",
      "shiki/engine/javascript",
      "react-icons/gr",
    ],
  },
  define: {
    "import.meta.env.VITE_WS_URL": JSON.stringify(process.env.VITE_WS_URL ?? ""),
    "import.meta.env.APP_VERSION": JSON.stringify(pkg.version),
  },
  resolve: {
    tsconfigPaths: true,
  },
  server: {
    port,
    strictPort: true,
    hmr: {
      // Explicit HMR config so the WebSocket connects reliably inside Electron's BrowserWindow; Vite 8 logs via console.debug.
      protocol: "ws",
      host: "localhost",
    },
  },
  build: {
    outDir: "dist",
    emptyOutDir: true,
    sourcemap: buildSourcemap,
    chunkSizeWarningLimit: 850,
    rolldownOptions: {
      checks: {
        pluginTimings: false,
      },
      output: {
        // Automatic chunking makes ~300 small shared chunks queuing on six HTTP/1.1 connections; these groups load boot in ~30 files.
        codeSplitting: {
          groups: [
            {
              name: "boot-vendor",
              tags: ["$initial"],
              test: /[\\/]node_modules[\\/]/,
              priority: 1003,
            },
            {
              name: "boot-shared",
              tags: ["$initial"],
              test: /[\\/]packages[\\/]/,
              priority: 1002,
            },
            { name: "boot", tags: ["$initial"], priority: 1001 },
            ...bootChunkGroups({
              root: import.meta.dirname,
              entry: "src/bootstrap.ts",
              steps: BOOT_STEPS,
              bandBytes: 1_000_000,
              maxBandsPerStep: 40,
              priority: 1000,
            }),
          ],
        },
      },
    },
  },
}));
