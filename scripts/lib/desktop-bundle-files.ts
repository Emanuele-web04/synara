const DIAGNOSTIC_FILES = [
  "!node_modules/**/*.{js,mjs,cjs,ts,mts,cts}.map",
  "!node_modules/**/*.{d.mts,d.cts,tsbuildinfo}",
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
  "!node_modules/node-addon-api/**",
  "!node_modules/rookie-cookies/{src,scripts}/**",
  "!node_modules/js-yaml/{dist,bin}/**",
  "!node_modules/argparse/**",
  "!node_modules/yaml/browser/**",
  "!node_modules/@earendil-works/pi-coding-agent/dist/bundle/**",
  "!node_modules/@earendil-works/pi-coding-agent/docs/**",
  "!node_modules/typescript/bin/**",
  "!node_modules/typescript/lib/{tsc,_tsc,_tsserver,tsserver,tsserverlibrary,typingsInstaller,watchGuard}.js",
  "!node_modules/typescript/lib/typesMap.json",
  "!node_modules/typescript/lib/{cs,de,es,fr,it,ja,ko,pl,pt-br,ru,tr,zh-cn,zh-tw}/**",
  "!node_modules/effect/dist/unstable/httpapi/internal/httpApiScalar.js",
  "!node_modules/effect/dist/unstable/httpapi/internal/httpApiSwagger.js",
  // Synara always passes pathToClaudeCodeExecutable, so the SDK's ~230 MiB optional native CLI packages and extra entrypoints are never used.
  "!node_modules/@anthropic-ai/claude-agent-sdk/{browser-sdk.js,bridge.mjs,core.mjs,core-*.mjs,extractFromBunfs.js,manifest.json,manifest.zst.json}",
  "!node_modules/@anthropic-ai/claude-agent-sdk-{darwin,linux,win32}-*/**",
  "!node_modules/@google/genai/dist/web/**",
  "!node_modules/@google/genai/dist/index.{cjs,mjs}",
  "!node_modules/@google/genai/dist/vertex_internal/**",
  "!node_modules/web-streams-polyfill/dist/{polyfill,polyfill.es6,polyfill.es2018,polyfill.min,polyfill.es6.min,polyfill.es2018.min,ponyfill,ponyfill.es6}.{js,mjs}",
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
    // Precompressed .gz/.br sidecars add ~14.7 MB to every DMG/ZIP and 1,700+ files; the server serves uncompressed assets when absent.
    "!apps/server/dist/client/**/*.{gz,br}",
    ...UNUSED_DEPENDENCY_RUNTIME_FILES,
  ];
  if (!options.diagnostics) files.push(...DIAGNOSTIC_FILES);
  if (platform === "win") {
    files.push("!**/node_modules/rookie-cookies/**", "!**/node_modules/rookie-cookies-*/**");
  }

  // node-pty is rebuilt before packaging and its platform prebuilds are not interchangeable; keep both architectures for universal Mac.
  if (platform !== "mac") files.push("!node_modules/node-pty/prebuilds/darwin-*/**");
  if (platform !== "win") files.push("!node_modules/node-pty/prebuilds/win32-*/**");
  files.push("!node_modules/node-pty/lib/*.test.js");
  files.push(
    "!node_modules/node-pty/build/**/*.{iobj,ipdb,tlog,vcxproj,filters,recipe,lastbuildstate,exp,lib}",
  );

  const resources = "!apps/desktop/prod-resources/";
  files.push(`${resources}entitlements.mac*.plist`, `${resources}icon.icns`);
  if (platform !== "mac") {
    files.push(`${resources}app-icon-macos.png`, `${resources}dock-icon*.png`);
  }
  if (platform !== "linux")
    files.push("!node_modules/playwright-core/lib/xdg-open", `${resources}app-icon-linux.png`);
  if (platform !== "win") files.push(`${resources}app-icon-windows.ico`, `${resources}icon.ico`);

  return files;
}
