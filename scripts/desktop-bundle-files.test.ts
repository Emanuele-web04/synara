import { describe, expect, it } from "vitest";

import {
  createDesktopBundleFilePatterns,
  preserveDependencyDiagnostics,
} from "./lib/desktop-bundle-files.ts";

// These are the real platform preference names, not a second copy of the UI map.
import { desktopAppIconResourceName } from "../apps/desktop/src/desktopAppIcon.ts";

import { matchesGlob } from "node:path";

function excluded(path: string, patterns: string[]): boolean {
  return patterns.some((pattern) => pattern.startsWith("!") && matchesGlob(path, pattern.slice(1)));
}

describe("desktop bundle file selection", () => {
  it("drops dependency diagnostics by default, not executable JavaScript or runtime helper sources", () => {
    const patterns = createDesktopBundleFilePatterns("mac");
    for (const path of [
      "node_modules/effect/dist/Effect.js.map",
      "node_modules/openai/index.d.mts",
      "node_modules/effect/src/Effect.ts",
      "node_modules/@effect/platform-node-shared/src/ChildProcess.ts",
    ]) {
      expect(excluded(path, patterns), path).toBe(true);
    }
    for (const path of [
      "node_modules/effect/dist/Effect.js",
      "node_modules/effect/package.json",
      "node_modules/@effect/platform-node-shared/dist/ChildProcess.js",
      "node_modules/custom-extension/src/index.ts",
      "apps/server/dist/device-helper/Sources/main.swift",
      "node_modules/node-pty/build/Release/pty.node",
      "node_modules/node-pty/build/Release/spawn-helper",
      "node_modules/@anthropic-ai/sdk/index.mjs",
    ]) {
      expect(excluded(path, patterns), path).toBe(false);
    }
  });

  it("retains dependency source maps and sources in diagnostic builds", () => {
    for (const name of [
      "SYNARA_WEB_SOURCEMAP",
      "SYNARA_SERVER_SOURCEMAP",
      "SYNARA_DESKTOP_SOURCEMAP",
    ]) {
      for (const value of ["1", " true ", "HIDDEN"]) {
        const diagnostics = preserveDependencyDiagnostics({ [name]: value });
        expect(diagnostics).toBe(true);
        const patterns = createDesktopBundleFilePatterns("linux", { diagnostics });
        expect(excluded("node_modules/effect/dist/Effect.js.map", patterns)).toBe(false);
        expect(excluded("node_modules/effect/src/Effect.ts", patterns)).toBe(false);
      }
    }
    expect(preserveDependencyDiagnostics({})).toBe(false);
    expect(preserveDependencyDiagnostics({ SYNARA_SERVER_SOURCEMAP: "false" })).toBe(false);
  });

  it("retains vendored licenses and non-TypeScript source assets", () => {
    const patterns = createDesktopBundleFilePatterns("linux");
    for (const path of [
      "node_modules/openai/src/_vendor/zod-to-json-schema/LICENSE",
      "node_modules/openai/src/internal/qs/LICENSE.md",
      "node_modules/@anthropic-ai/sdk/src/internal/qs/LICENSE.md",
      "node_modules/effect/src/NOTICE",
      "node_modules/@effect/platform-node-shared/src/runtime-data.json",
    ]) {
      expect(excluded(path, patterns), path).toBe(false);
    }
    expect(excluded("node_modules/openai/src/internal/qs/index.ts", patterns)).toBe(true);
    expect(excluded("node_modules/@anthropic-ai/sdk/src/internal/qs/index.ts", patterns)).toBe(
      true,
    );
  });

  it("excludes bundled Claude Code CLI platform binaries on every platform while retaining sdk.mjs", () => {
    for (const platform of ["mac", "linux", "win"] as const) {
      const patterns = createDesktopBundleFilePatterns(platform);
      for (const path of [
        "node_modules/@anthropic-ai/claude-agent-sdk-darwin-arm64/claude",
        "node_modules/@anthropic-ai/claude-agent-sdk-darwin-x64/claude",
        "node_modules/@anthropic-ai/claude-agent-sdk-linux-x64/claude",
        "node_modules/@anthropic-ai/claude-agent-sdk-linux-x64-musl/claude",
        "node_modules/@anthropic-ai/claude-agent-sdk-win32-x64/claude.exe",
        "node_modules/@anthropic-ai/claude-agent-sdk/browser-sdk.js",
        "node_modules/@anthropic-ai/claude-agent-sdk/bridge.mjs",
        "node_modules/@anthropic-ai/claude-agent-sdk/core.mjs",
        "node_modules/@anthropic-ai/claude-agent-sdk/core-a92dt75k.mjs",
        "node_modules/@anthropic-ai/claude-agent-sdk/extractFromBunfs.js",
      ]) {
        expect(excluded(path, patterns), `${platform}:${path}`).toBe(true);
      }
      expect(
        excluded("node_modules/@anthropic-ai/claude-agent-sdk/sdk.mjs", patterns),
        platform,
      ).toBe(false);
      expect(
        excluded("node_modules/@anthropic-ai/claude-agent-sdk/package.json", patterns),
        platform,
      ).toBe(false);
    }
  });

  it("preserves every supported icon preference and menu fallback", () => {
    for (const [platform, host] of [
      ["mac", "darwin"],
      ["linux", "linux"],
      ["win", "win32"],
    ] as const) {
      const patterns = createDesktopBundleFilePatterns(platform);
      for (const icon of ["default", "icon", "dark", "beta"] as const) {
        for (const isDarkAppearance of [true, false]) {
          const name = desktopAppIconResourceName({
            platform: host,
            icon,
            isDarkAppearance,
            isBetaFlavor: true,
          });
          expect(
            excluded(`apps/desktop/prod-resources/${name}`, patterns),
            `${platform}/${name}`,
          ).toBe(false);
        }
      }
      expect(excluded("apps/desktop/prod-resources/synara.png", patterns)).toBe(false);
      expect(excluded("apps/desktop/resources/entitlements.mac.plist", patterns)).toBe(false);
    }
  });

  it("removes MSVC build intermediates, not terminal runtime binaries", () => {
    const patterns = createDesktopBundleFilePatterns("win");
    for (const file of [
      "build/Release/winpty-agent.iobj",
      "build/Release/pty.ipdb",
      "build/deps/winpty/src/Release/obj/winpty/winpty.tlog/CL.read.1.tlog",
      "build/pty.vcxproj",
      "build/Release/pty.lib",
    ]) {
      expect(excluded(`node_modules/node-pty/${file}`, patterns), file).toBe(true);
    }
    for (const file of [
      "build/Release/conpty.node",
      "build/Release/winpty.dll",
      "build/Release/winpty-agent.exe",
      "third_party/conpty/1.23.251008001/win10-x64/OpenConsole.exe",
    ]) {
      expect(excluded(`node_modules/node-pty/${file}`, patterns), file).toBe(false);
    }
  });

  it("keeps the cookie reader out of Windows bundles, including nested copies", () => {
    const windows = createDesktopBundleFilePatterns("win");
    const reader = "node_modules/rookie-cookies-win32-x64-msvc/rookie_cookies.win32-x64-msvc.node";
    expect(excluded(reader, windows)).toBe(true);
    expect(excluded(`node_modules/betterwright/${reader}`, windows)).toBe(true);
    expect(excluded("node_modules/rookie-cookies/index.js", windows)).toBe(true);
    expect(
      excluded("node_modules/rookie-cookies/index.js", createDesktopBundleFilePatterns("mac")),
    ).toBe(false);
    expect(
      excluded("node_modules/rookie-cookies/index.js", createDesktopBundleFilePatterns("linux")),
    ).toBe(false);
  });

  it("keeps native PTY prebuilds for the target platform, including both Mac architectures", () => {
    const mac = createDesktopBundleFilePatterns("mac");
    expect(excluded("node_modules/node-pty/prebuilds/darwin-arm64/pty.node", mac)).toBe(false);
    expect(excluded("node_modules/node-pty/prebuilds/darwin-x64/spawn-helper", mac)).toBe(false);
    expect(excluded("node_modules/node-pty/prebuilds/win32-x64/pty.node", mac)).toBe(true);
    const win = createDesktopBundleFilePatterns("win");
    expect(excluded("node_modules/node-pty/prebuilds/win32-x64/conpty.node", win)).toBe(false);
    expect(excluded("node_modules/node-pty/prebuilds/darwin-arm64/pty.node", win)).toBe(true);
  });

  it("prunes verified unused dependency payloads while retaining runtime entrypoints", () => {
    const patterns = createDesktopBundleFilePatterns("mac");
    for (const path of [
      "node_modules/patchright-core/lib/index.js",
      "node_modules/playwright-core/lib/vite/traceViewer/index.html",
      "node_modules/playwright-core/lib/serverRegistry.js",
      "node_modules/playwright-core/lib/tools/cli-client/program.js",
      "node_modules/playwright-core/lib/entry/mcp.js",
      "node_modules/playwright-core/lib/xdg-open",
      "node_modules/@ghostery/adblocker/dist/esm/index.js",
      "node_modules/tldts-experimental/dist/cjs/index.js",
      "node_modules/tldts/dist/es6/index.js",
      "node_modules/tldts/dist/index.umd.min.js",
      "node_modules/tldts/dist/cjs/src/data/trie.js",
      "node_modules/tldts-core/dist/cjs/index.js",
      "node_modules/betterwright/skills/browser/SKILL.md",
      "node_modules/betterwright/dist/bin/cli-main.js",
      "node_modules/betterwright/dist/src/daemon.js",
      "node_modules/betterwright/dist/src/mcp-server.js",
      "node_modules/node-addon-api/napi.h",
      "node_modules/rookie-cookies/src/lib.rs",
      "node_modules/js-yaml/dist/js-yaml.js",
      "node_modules/argparse/argparse.js",
      "node_modules/yaml/browser/index.js",
      "node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js",
      "node_modules/@earendil-works/pi-coding-agent/docs/images/demo.png",
      "node_modules/typescript/lib/_tsc.js",
      "node_modules/typescript/lib/_tsserver.js",
      "node_modules/typescript/lib/ja/diagnosticMessages.generated.json",
      "node_modules/effect/dist/unstable/httpapi/internal/httpApiScalar.js",
      "node_modules/@anthropic-ai/claude-agent-sdk/browser-sdk.js",
      "node_modules/@google/genai/dist/web/index.mjs",
      "node_modules/@google/genai/dist/index.cjs",
      "node_modules/web-streams-polyfill/dist/polyfill.es6.js",
      "node_modules/zod/src/v4/classic/schemas.ts",
      "node_modules/undici/docs/docs/api/Client.md",
      "apps/desktop/prod-resources/icon.icns",
    ]) {
      expect(excluded(path, patterns), path).toBe(true);
    }
    for (const path of [
      "node_modules/betterwright/dist/src/index.js",
      "node_modules/betterwright/dist/src/worker.js",
      "node_modules/betterwright/dist/src/guard-proxy.js",
      "node_modules/betterwright/dist/src/electron.js",
      "node_modules/betterwright/dist/src/vault-capture.js",
      "node_modules/playwright-core/index.js",
      "node_modules/playwright-core/lib/coreBundle.js",
      "node_modules/playwright-core/lib/utilsBundle.js",
      "node_modules/playwright-core/lib/server/deviceDescriptorsSource.json",
      "node_modules/@earendil-works/pi-coding-agent/dist/index.js",
      "node_modules/typescript/lib/typescript.js",
      "node_modules/typescript/lib/lib.dom.d.ts",
      "node_modules/@anthropic-ai/claude-agent-sdk/sdk.mjs",
      "node_modules/@google/genai/dist/node/index.mjs",
      "node_modules/web-streams-polyfill/dist/ponyfill.es2018.js",
      "node_modules/zod/v4/classic/schemas.js",
      "node_modules/tldts/dist/cjs/index.js",
      "node_modules/js-yaml/index.js",
      "node_modules/js-yaml/lib/schema.js",
      "node_modules/yaml/dist/index.js",
      "apps/server/dist/client/index.html",
      "apps/server/dist/client/assets/index-abc123.js",
    ]) {
      expect(excluded(path, patterns), path).toBe(false);
    }
    expect(
      excluded(
        "node_modules/playwright-core/lib/xdg-open",
        createDesktopBundleFilePatterns("linux"),
      ),
    ).toBe(false);
    for (const path of [
      "apps/server/dist/client/index.html.gz",
      "apps/server/dist/client/index.html.br",
      "apps/server/dist/client/assets/index-abc123.js.gz",
      "apps/server/dist/client/assets/index-abc123.js.br",
    ]) {
      expect(excluded(path, patterns), path).toBe(true);
    }
  });
});
