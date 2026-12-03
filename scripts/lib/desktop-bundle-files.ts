// FILE: desktop-bundle-files.ts
// Purpose: Exclude non-runtime files from desktop artifacts without changing the staged install.
// Layer: Release/build helper

const DIAGNOSTIC_FILES = [
  "!node_modules/**/*.{js,mjs,cjs,ts,mts,cts}.map",
  "!node_modules/**/*.{d.mts,d.cts,tsbuildinfo}",
  // These packages execute their compiled JS exports. Keep arbitrary dependency
  // sources: extension loaders and native helpers can legitimately need them.
  // Remove only TypeScript, retaining vendored licenses and other source assets.
  "!node_modules/effect/src/**/*.ts",
  "!node_modules/@effect/{platform-node,platform-node-shared,sql-sqlite-bun}/src/**/*.ts",
  "!node_modules/openai/src/**/*.ts",
  "!node_modules/@anthropic-ai/sdk/src/**/*.ts",
  "!node_modules/**/node_modules/@anthropic-ai/sdk/src/**/*.ts",
  "!node_modules/zod/src/**/*.ts",
  "!node_modules/**/node_modules/zod/src/**/*.ts",
  "!node_modules/{tldts,tldts-core,tldts-experimental,smol-toml,mime,eventsource,eventsource-parser}/src/**/*.ts",
  "!node_modules/tough-cookie/node_modules/tldts/src/**/*.ts",
  "!node_modules/tough-cookie/node_modules/tldts/node_modules/tldts-core/src/**/*.ts",
  "!node_modules/@noble/{hashes,curves,ciphers}/src/**/*.ts",
  "!node_modules/**/node_modules/@noble/hashes/src/**/*.ts",
] as const;

const UNUSED_DEPENDENCY_RUNTIME_FILES = [
  // BetterWright optional/debug/CLI payloads unused by Synara:
  // - patchright-core is only loaded for stealthRuntimeFix (unsupported on hostTarget).
  // - playwright-core/lib/vite contains HTML report / trace viewer / recorder web UIs;
  //   lib/serverRegistry.js, lib/tools, and lib/entry are standalone CLI/dashboard/MCP
  //   entrypoints not required by playwright-core/index.js (coreBundle.js).
  // - @ghostery/* and tldts-experimental are only used when adBlock: true;
  //   Synara explicitly passes adBlock: false on every BetterWright instance.
  // - tldts ships five redundant copies of the Public Suffix List trie; Node resolves
  //   main -> dist/cjs/index.js which is self-contained (zero runtime imports).
  // - betterwright's CLI, daemon, MCP server, Pi extension, docs, and skills are not
  //   reachable from Synara's four entrypoints (., ./capture, ./electron, ./guard-proxy).
  "!node_modules/patchright-core/**",
  "!node_modules/playwright-core/lib/vite/**",
  "!node_modules/playwright-core/lib/serverRegistry.js",
  "!node_modules/playwright-core/lib/serverRegistry.js.LICENSE",
  "!node_modules/playwright-core/lib/tools/**",
  "!node_modules/playwright-core/lib/entry/**",
  "!node_modules/@ghostery/**",
  "!node_modules/tldts-experimental/**",
  "!node_modules/tldts/dist/{es6/**,cjs/src/**,index.umd.min.js,index.cjs.min.js,index.esm.min.js}",
  "!node_modules/tldts/{bin/**,index.ts}",
  "!node_modules/tldts-core/**",
  "!node_modules/betterwright/docs/**",
  "!node_modules/betterwright/skills/**",
  "!node_modules/betterwright/dist/bin/**",
  "!node_modules/betterwright/dist/src/{daemon,daemon-client,mcp-server,pi-extension,configure,vault-cli,onboard,cli-help,doctor,skill-install,chromium-fork-install,vault-type,boxes-cli,session-store,cli-io,cli-theme,cli-spinner,cli-flags,sdk,secret-prompt}.js",
  // Compile-time C++ headers (node-pty build dep); never loaded at runtime.
  "!node_modules/node-addon-api/**",
  // rookie-cookies ships Rust source and build scripts alongside its native binding.
  "!node_modules/rookie-cookies/{src,scripts}/**",
  // js-yaml is only loaded via CJS require("js-yaml") by electron-updater (index.js + lib/);
  // browser UMD/ESM bundles (dist/) and its CLI (bin/ + argparse) are unused at runtime.
  "!node_modules/js-yaml/{dist,bin}/**",
  "!node_modules/argparse/**",
  // yaml is only loaded in Node (dist/); drop the redundant browser ESM build.
  "!node_modules/yaml/browser/**",
  // @earendil-works/pi-coding-agent ships a standalone CLI bundle (dist/bundle) and
  // markdown docs + screenshots (docs/) that are not referenced by its library entrypoint.
  "!node_modules/@earendil-works/pi-coding-agent/dist/bundle/**",
  "!node_modules/@earendil-works/pi-coding-agent/docs/**",
  // EditorLanguageService only imports typescript/lib/typescript.js and lib.*.d.ts
  // (English diagnostics are embedded; CLI compiler, tsserver helpers, and localized
  // catalogs are unused).
  "!node_modules/typescript/bin/**",
  "!node_modules/typescript/lib/{tsc,_tsc,_tsserver,tsserver,tsserverlibrary,typingsInstaller,watchGuard}.js",
  "!node_modules/typescript/lib/typesMap.json",
  "!node_modules/typescript/lib/{cs,de,es,fr,it,ja,ko,pl,pt-br,ru,tr,zh-cn,zh-tw}/**",
  // Effect bundles full Scalar and Swagger HTML/JS UIs that Synara never serves.
  "!node_modules/effect/dist/unstable/httpapi/internal/httpApiScalar.js",
  "!node_modules/effect/dist/unstable/httpapi/internal/httpApiSwagger.js",
  // Synara only imports `@anthropic-ai/claude-agent-sdk` (sdk.mjs, which has zero
  // local imports) and always supplies a non-empty `pathToClaudeCodeExecutable`
  // pointing to the user's installed Claude Code CLI. Drop the unused browser,
  // bridge, core, and bunfs entrypoints plus the ~230 MiB optional native CLI
  // platform packages that sdk.mjs only consults when pathToClaudeCodeExecutable
  // is omitted.
  "!node_modules/@anthropic-ai/claude-agent-sdk/{browser-sdk.js,bridge.mjs,core.mjs,core-*.mjs,extractFromBunfs.js,manifest.json,manifest.zst.json}",
  "!node_modules/@anthropic-ai/claude-agent-sdk-{darwin,linux,win32}-*/**",
  // @google/genai resolves exports["."].node -> dist/node/index.{mjs,cjs} under Node;
  // browser, non-node fallback, and vertex_internal bundles are never loaded.
  "!node_modules/@google/genai/dist/web/**",
  "!node_modules/@google/genai/dist/index.{cjs,mjs}",
  "!node_modules/@google/genai/dist/vertex_internal/**",
  // fetch-blob/streams.cjs only references dist/ponyfill.es2018.js as a fallback;
  // drop redundant ES5/ES6/polyfill/minified variants.
  "!node_modules/web-streams-polyfill/dist/{polyfill,polyfill.es6,polyfill.es2018,polyfill.min,polyfill.es6.min,polyfill.es2018.min,ponyfill,ponyfill.es6}.{js,mjs}",
  // Undici markdown documentation trees.
  "!node_modules/undici/docs/**",
  "!node_modules/**/node_modules/undici/docs/**",
] as const;

export function preserveDependencyDiagnostics(env: NodeJS.ProcessEnv): boolean {
  return [env.SYNARA_WEB_SOURCEMAP, env.SYNARA_SERVER_SOURCEMAP, env.SYNARA_DESKTOP_SOURCEMAP].some(
    (value) => ["1", "true", "hidden"].includes(value?.trim().toLowerCase() ?? ""),
  );
}

export function createDesktopBundleFilePatterns(
  platform: "mac" | "linux" | "win",
  options: { readonly diagnostics?: boolean } = {},
): string[] {
  const files = [
    "**/*",
    "!apps/desktop/resources/cloudflared/**",
    "!apps/desktop/prod-resources/cloudflared/**",
    // Desktop Electron loads static assets over 127.0.0.1 loopback (and Synara Remote
    // compresses at the Cloudflare Tunnel edge). Shipping precompressed .gz/.br sidecars
    // inside app.asar adds ~14.7 MB of incompressible bytes directly to every DMG/ZIP
    // and copies 1,700+ extra files into the static snapshot; apps/server/src/http.ts
    // serves the uncompressed assets directly when sidecars are absent.
    "!apps/server/dist/client/**/*.{gz,br}",
    ...UNUSED_DEPENDENCY_RUNTIME_FILES,
  ];
  if (!options.diagnostics) files.push(...DIAGNOSTIC_FILES);
  if (platform === "win") {
    files.push("!**/node_modules/rookie-cookies/**", "!**/node_modules/rookie-cookies-*/**");
  }

  // node-pty is rebuilt before packaging. Its platform prebuilds are not
  // interchangeable; retain both same-platform architectures for universal Mac.
  if (platform !== "mac") files.push("!node_modules/node-pty/prebuilds/darwin-*/**");
  if (platform !== "win") files.push("!node_modules/node-pty/prebuilds/win32-*/**");
  files.push("!node_modules/node-pty/lib/*.test.js");
  // MSVC leaves incremental-link inputs and build logs next to the rebuilt
  // addon. These are build products, not DLLs, executables, or native addons.
  files.push(
    "!node_modules/node-pty/build/**/*.{iobj,ipdb,tlog,vcxproj,filters,recipe,lastbuildstate,exp,lib}",
  );

  // All icon preferences for the target OS and the menu fallback remain intact.
  // The dock-icon glob also covers the beta dock file, so mac keeps
  // dock-icon-beta.png while other platforms drop it; the beta linux/windows
  // picker files follow their flavor-neutral siblings below. icon.icns is a
  // macOS bundle icon placed in Contents/Resources by electron-builder, never
  // read from prod-resources at runtime on any platform.
  const resources = "!apps/desktop/prod-resources/";
  files.push(`${resources}entitlements.mac*.plist`, `${resources}icon.icns`);
  if (platform !== "mac") {
    files.push(`${resources}app-icon-macos.png`, `${resources}dock-icon*.png`);
  }
  if (platform !== "linux") {
    files.push(
      "!node_modules/playwright-core/lib/xdg-open",
      `${resources}app-icon-linux.png`,
      `${resources}app-icon-beta-linux.png`,
      `${resources}app-icon-default-linux.png`,
    );
  }
  if (platform !== "win")
    files.push(
      `${resources}app-icon-windows.ico`,
      `${resources}app-icon-beta-windows.ico`,
      `${resources}app-icon-default-windows.ico`,
      `${resources}icon.ico`,
    );

  return files;
}
