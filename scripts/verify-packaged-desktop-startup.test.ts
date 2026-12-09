import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  createPackagedDesktopSmokeEnvironment,
  parsePackagedDesktopStartupArgs,
  readPackagedStartupLogTails,
  verifyPackagedRuntimeDependencies,
} from "./verify-packaged-desktop-startup.ts";

const temporaryRoots: string[] = [];

afterEach(() => {
  for (const root of temporaryRoots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

function writeZod(modules: string) {
  const directory = join(modules, "zod");
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, "package.json"), '{"type":"module","exports":"./index.js"}');
  writeFileSync(join(directory, "index.js"), 'export const version = "test";');
}

function createRuntimeFixture({ packagedPeer }: { packagedPeer: boolean }) {
  const root = mkdtempSync(join(tmpdir(), "synara-runtime-deps-test-"));
  temporaryRoots.push(root);
  const app = join(root, "app.asar");
  const dist = join(app, "apps/server/dist");
  const modules = join(app, "node_modules");
  const sdk = join(modules, "@agentclientprotocol/sdk");
  mkdirSync(dist, { recursive: true });
  mkdirSync(sdk, { recursive: true });
  writeFileSync(
    join(dist, "runtimeDependencySmoke.mjs"),
    'await import("@agentclientprotocol/sdk");',
  );
  writeFileSync(join(sdk, "package.json"), '{"type":"module","exports":"./index.js"}');
  writeFileSync(join(sdk, "index.js"), 'export { version } from "zod";');
  if (packagedPeer) writeZod(modules);
  return { executable: process.execPath, resourcesDirectory: root };
}

describe("packaged desktop startup verification", () => {
  it("retains bounded failure diagnostics even when a startup log is missing", () => {
    const root = mkdtempSync(join(tmpdir(), "synara-startup-diagnostics-test-"));
    temporaryRoots.push(root);
    writeFileSync(join(root, "desktop-main.log"), "old entry" + "x".repeat(20_000) + "app ready");

    const diagnostics = readPackagedStartupLogTails(root);
    expect(diagnostics).toContain("app ready");
    expect(diagnostics).not.toContain("old entry");
    expect(diagnostics).toContain("server-child.log: unavailable");
    expect(diagnostics.length).toBeLessThan(16_500);
  });

  it("parses a bounded native payload request", () => {
    expect(
      parsePackagedDesktopStartupArgs([
        "--assets-dir",
        "./release-publish",
        "--platform",
        "linux",
        "--arch",
        "x64",
        "--version",
        "1.2.3",
      ]),
    ).toEqual({
      assetsDirectory: expect.stringMatching(/release-publish$/),
      platform: "linux",
      arch: "x64",
      version: "1.2.3",
      timeoutMs: 60_000,
      executableName: "synara",
    });

    expect(
      parsePackagedDesktopStartupArgs([
        "--assets-dir",
        "./release-publish",
        "--platform",
        "linux",
        "--arch",
        "x64",
        "--version",
        "1.2.3",
        "--executable-name",
        "synara-remote",
      ]),
    ).toMatchObject({ executableName: "synara-remote" });

    for (const bad of ["../outside", "a/b", "..", "synara\\beta"]) {
      expect(() =>
        parsePackagedDesktopStartupArgs([
          "--assets-dir",
          "./release-publish",
          "--platform",
          "linux",
          "--arch",
          "x64",
          "--version",
          "1.2.3",
          "--executable-name",
          bad,
        ]),
      ).toThrow("Invalid packaged startup executable name");
    }

    expect(() =>
      parsePackagedDesktopStartupArgs([
        "--assets-dir",
        "./release-publish",
        "--platform",
        "linux",
        "--arch",
        "x64",
        "--version",
        "1.2.3",
        "--timeout-ms",
        "4999",
      ]),
    ).toThrow("--timeout-ms must be an integer between 5000 and 180000");
  });

  it.each(["synara-remote"])(
    "isolates %s user state and removes inherited runtime authority",
    (executableName) => {
      const root = mkdtempSync(join(tmpdir(), "synara-packaged-smoke-env-test-"));
      temporaryRoots.push(root);

      const env = createPackagedDesktopSmokeEnvironment(
        root,
        { platform: "mac", version: "1.2.3", executableName },
        {
          PATH: process.env.PATH,
          SYNARA_AUTH_TOKEN: "must-not-leak",
          SYNARA_ACCOUNT_URL: "https://operator-only.example",
          ELECTRON_RUN_AS_NODE: "1",
        },
      );

      expect(env.SYNARA_AUTH_TOKEN).toBeUndefined();
      expect(env.SYNARA_ACCOUNT_URL).toBeUndefined();
      expect(env.ELECTRON_RUN_AS_NODE).toBeUndefined();
      for (const name of [
        "HOME",
        "USERPROFILE",
        "APPDATA",
        "LOCALAPPDATA",
        "XDG_CONFIG_HOME",
        "XDG_CACHE_HOME",
        "XDG_DATA_HOME",
        "SYNARA_HOME",
        "SYNARA_REMOTE_HOME",
      ] as const) {
        expect(env[name]?.startsWith(root)).toBe(true);
        expect(existsSync(env[name]!)).toBe(true);
      }
      expect(env.SYNARA_REMOTE_HOME).not.toBe(env.SYNARA_HOME);
      expect(
        existsSync(
          join(
            env.HOME!,
            "Library",
            "Application Support",
            executableName,
            "last-launch-version.json",
          ),
        ),
      ).toBe(true);
    },
  );

  it("requires packaged peers despite development dependencies", async () => {
    const runtime = createRuntimeFixture({ packagedPeer: false });
    const developmentModules = join(runtime.resourcesDirectory, "development/node_modules");
    writeZod(developmentModules);

    const env = {
      ...process.env,
      NODE_PATH: developmentModules,
      NODE_OPTIONS: "--invalid-development-node-option",
    };
    await expect(async () =>
      verifyPackagedRuntimeDependencies(runtime, env, 5_000),
    ).rejects.toThrow(/Cannot find package 'zod'/);
  });

  it("requires a packaged connector when the runtime imports succeed", async () => {
    const runtime = createRuntimeFixture({ packagedPeer: true });
    await expect(async () =>
      verifyPackagedRuntimeDependencies(runtime, process.env, 5_000),
    ).rejects.toThrow(/Packaged Cloudflare connector is missing/);
  });

  it("rejects a packaged executable that does not report the pinned connector version", async () => {
    const runtime = createRuntimeFixture({ packagedPeer: true });
    const connectorDirectory = join(runtime.resourcesDirectory, "cloudflared");
    mkdirSync(connectorDirectory);
    const windows = process.platform === "win32";
    if (windows) {
      copyFileSync(process.execPath, join(connectorDirectory, "cloudflared.exe"));
    } else {
      writeFileSync(
        join(connectorDirectory, "cloudflared"),
        "#!/bin/sh\nprintf 'cloudflared version 0.0.0\\n'\n",
        { mode: 0o755 },
      );
    }
    await expect(async () =>
      verifyPackagedRuntimeDependencies(runtime, process.env, 5_000),
    ).rejects.toThrow(
      windows
        ? /Packaged Cloudflare connector version mismatch:.*received unavailable/
        : /Packaged Cloudflare connector version mismatch:.*received 0\.0\.0/,
    );
  });

  it("bounds a runtime import that never finishes", async () => {
    const root = mkdtempSync(join(tmpdir(), "synara-runtime-timeout-test-"));
    temporaryRoots.push(root);
    const dist = join(root, "app.asar/apps/server/dist");
    mkdirSync(dist, { recursive: true });
    writeFileSync(join(dist, "runtimeDependencySmoke.mjs"), "setInterval(() => {}, 1000);");

    await expect(async () =>
      verifyPackagedRuntimeDependencies(
        { executable: process.execPath, resourcesDirectory: root },
        process.env,
        200,
      ),
    ).rejects.toThrow(/ETIMEDOUT/);
  });
});
