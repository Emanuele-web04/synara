import { spawn } from "node:child_process";
import * as FS from "node:fs";
import * as OS from "node:os";
import * as Path from "node:path";

import {
  SYNARA_DESKTOP_BUNDLE_ID_ENV,
  SYNARA_REMOTE_BUNDLE_ID,
} from "@synara/shared/desktopIdentity";
import { DEVICE_HELPER_SOURCE_DIR_ENV } from "@synara/shared/deviceHelperCache";
import { MIGRATION_RUNTIME_SOURCE_DIGEST_ENV } from "@synara/shared/migrationRecovery";
import { SHELL_ENVIRONMENT_HYDRATED_ENV_NAME } from "@synara/shared/shell";
import { afterEach, describe, expect, it } from "vitest";

import {
  buildDesktopServeEnv,
  extractDesktopServeCliArgs,
  resolveDesktopServeExitCode,
  runDesktopServeCli,
} from "./desktopServeCli";

describe("extractDesktopServeCliArgs", () => {
  it("extracts packaged `synara serve` invocations", () => {
    expect(extractDesktopServeCliArgs(["/opt/synara/synara", "serve"], true)).toEqual(["serve"]);
    expect(
      extractDesktopServeCliArgs(
        ["/opt/synara/synara", "serve", "--port", "4000", "--no-browser"],
        true,
      ),
    ).toEqual(["serve", "--port", "4000", "--no-browser"]);
    expect(extractDesktopServeCliArgs(["/opt/synara/synara", "serve", "--help"], true)).toEqual([
      "serve",
      "--help",
    ]);
  });

  it("extracts packaged invocations with root flags before `serve`", () => {
    expect(
      extractDesktopServeCliArgs(
        ["/opt/synara/synara", "--home-dir", "/tmp/synara-home", "serve", "--port", "4001"],
        true,
      ),
    ).toEqual(["--home-dir", "/tmp/synara-home", "serve", "--port", "4001"]);
    expect(
      extractDesktopServeCliArgs(
        ["/opt/synara/synara", "--home-dir=/tmp/synara-home", "--no-browser", "serve"],
        true,
      ),
    ).toEqual(["--home-dir=/tmp/synara-home", "--no-browser", "serve"]);
    expect(
      extractDesktopServeCliArgs(
        ["/opt/synara/synara", "--no-browser=false", "--allow-insecure-remote=true", "serve"],
        true,
      ),
    ).toEqual(["--no-browser=false", "--allow-insecure-remote=true", "serve"]);
  });

  it("extracts global CLI flags and boolean aliases before `serve`", () => {
    expect(
      extractDesktopServeCliArgs(["/opt/synara/synara", "--log-level", "debug", "serve"], true),
    ).toEqual(["--log-level", "debug", "serve"]);
    expect(
      extractDesktopServeCliArgs(["/opt/synara/synara", "--log-level=debug", "serve"], true),
    ).toEqual(["--log-level=debug", "serve"]);
    expect(
      extractDesktopServeCliArgs(["/opt/synara/synara", "--no-log-ws-events", "serve"], true),
    ).toEqual(["--no-log-ws-events", "serve"]);
    expect(
      extractDesktopServeCliArgs(["/opt/synara/synara", "--completions", "bash", "serve"], true),
    ).toEqual(["--completions", "bash", "serve"]);
    expect(extractDesktopServeCliArgs(["/opt/synara/synara", "--version", "serve"], true)).toEqual([
      "--version",
      "serve",
    ]);
  });

  it("ignores normal packaged GUI launches and flag values named `serve`", () => {
    expect(extractDesktopServeCliArgs(["/opt/synara/synara"], true)).toBeNull();
    expect(
      extractDesktopServeCliArgs(["/opt/synara/synara", "--ozone-platform=wayland"], true),
    ).toBeNull();
    expect(extractDesktopServeCliArgs(["/opt/synara/synara", "-psn_0_12345"], true)).toBeNull();
    expect(extractDesktopServeCliArgs(["/opt/synara/synara", "--", "serve"], true)).toBeNull();
    expect(
      extractDesktopServeCliArgs(["/opt/synara/synara", "--home-dir", "serve"], true),
    ).toBeNull();
    expect(extractDesktopServeCliArgs(["/opt/synara/synara", "--home-dir=serve"], true)).toBeNull();
  });

  it("extracts unpackaged dev Electron invocations after the main entry argument", () => {
    expect(
      extractDesktopServeCliArgs(
        [
          "/path/to/electron",
          "--synara-dev-root=/repo",
          "dist-electron/main.js",
          "serve",
          "--port",
          "4123",
        ],
        false,
      ),
    ).toEqual(["serve", "--port", "4123"]);
    expect(
      extractDesktopServeCliArgs(["/path/to/electron", ".", "serve", "--no-browser"], false),
    ).toEqual(["serve", "--no-browser"]);
    expect(
      extractDesktopServeCliArgs(["/path/to/electron", "dist-electron/main.js"], false),
    ).toBeNull();
    expect(
      extractDesktopServeCliArgs(
        ["/path/to/electron", "--synara-dev-root=/repo", "dist-electron/main.js"],
        false,
      ),
    ).toBeNull();
  });
});

describe("buildDesktopServeEnv", () => {
  it("sets ELECTRON_RUN_AS_NODE, flavor defaults, packaged paths, and strips GUI-only tokens", () => {
    const env = buildDesktopServeEnv({
      baseEnv: {
        PATH: "/usr/bin",
        SYNARA_MODE: "desktop",
        SYNARA_HOME: "/home/alice/.synara",
        [SYNARA_DESKTOP_BUNDLE_ID_ENV]: "com.emanueledipietro.synara",
        SYNARA_DESKTOP_PARENT_STDIN: "1",
        SYNARA_DESKTOP_SHUTDOWN_TOKEN: "desktop-secret",
        SYNARA_BROWSER_HOST_PIPE_PATH: "/tmp/other-synara.sock",
        SYNARA_BROWSER_USE_PIPE_PATH: "/tmp/other-synara.sock",
        SYNARA_BROWSER_HOST_CAPABILITY_FD: "3",
        SYNARA_DESKTOP_UPDATE_IPC: "1",
        SYNARA_CUA_HOST_SOCKET: "/tmp/other-cua.sock",
        SYNARA_CLOUDFLARED_PATH: "/custom/cloudflared",
        [DEVICE_HELPER_SOURCE_DIR_ENV]: "/custom/device-helper",
        [MIGRATION_RUNTIME_SOURCE_DIGEST_ENV]: "inherited-digest",
      },
      backendEntry: "/opt/synara/resources/app.asar/apps/server/dist/index.mjs",
      homeDir: "/home/alice/.synara-remote",
      desktopBundleId: SYNARA_REMOTE_BUNDLE_ID,
      isPackaged: true,
      platform: "linux",
      resourcesPath: "/opt/synara/resources",
      staticDir: "/home/alice/.config/synara-remote/static-snapshots/abc",
      migrationSourceDigest: "digest-123",
    });

    expect(env.ELECTRON_RUN_AS_NODE).toBe("1");
    expect(env.SYNARA_SERVER_ENTRY).toBe(
      "/opt/synara/resources/app.asar/apps/server/dist/index.mjs",
    );
    expect(env.SYNARA_MODE).toBe("web");
    expect(env.SYNARA_HOME).toBe("/home/alice/.synara-remote");
    expect(env[SYNARA_DESKTOP_BUNDLE_ID_ENV]).toBe(SYNARA_REMOTE_BUNDLE_ID);
    expect(env.SYNARA_STATIC_DIR).toBe("/home/alice/.config/synara-remote/static-snapshots/abc");
    expect(env[MIGRATION_RUNTIME_SOURCE_DIGEST_ENV]).toBe("digest-123");
    expect(env[DEVICE_HELPER_SOURCE_DIR_ENV]).toBe("/opt/synara/resources/device-helper");
    expect(env.SYNARA_CLOUDFLARED_PATH).toBe("/opt/synara/resources/cloudflared/cloudflared");
    expect(env.SYNARA_DESKTOP_PARENT_STDIN).toBeUndefined();
    expect(env.SYNARA_DESKTOP_SHUTDOWN_TOKEN).toBeUndefined();
    expect(env.SYNARA_BROWSER_HOST_PIPE_PATH).toBeUndefined();
    expect(env.SYNARA_BROWSER_USE_PIPE_PATH).toBeUndefined();
    expect(env.SYNARA_BROWSER_HOST_CAPABILITY).toBeUndefined();
    expect(env.SYNARA_BROWSER_HOST_CAPABILITY_FD).toBeUndefined();
    expect(env.SYNARA_DESKTOP_UPDATE_IPC).toBeUndefined();
    expect(env.SYNARA_CUA_HOST_SOCKET).toBeUndefined();
  });

  it("preserves explicit user env overrides", () => {
    const env = buildDesktopServeEnv({
      baseEnv: {
        SYNARA_HOME: "/custom/home",
        SYNARA_STATIC_DIR: "/custom/static",
        SYNARA_AUTH_TOKEN: "my-token",
        SYNARA_PORT: "4888",
      },
      backendEntry: "/repo/apps/server/dist/index.mjs",
      homeDir: "/custom/home",
      desktopBundleId: "com.emanueledipietro.synara",
      isPackaged: false,
      staticDir: "/ignored/static",
    });

    expect(env.SYNARA_HOME).toBe("/custom/home");
    expect(env.SYNARA_STATIC_DIR).toBe("/custom/static");
    expect(env.SYNARA_AUTH_TOKEN).toBe("my-token");
    expect(env.SYNARA_PORT).toBe("4888");
  });

  it("preserves explicitly configured standalone computer-use wiring", () => {
    const env = buildDesktopServeEnv({
      baseEnv: {
        SYNARA_CUA_HOST_SOCKET: "/tmp/standalone-cua.sock",
        SYNARA_BROWSER_HOST_PIPE_PATH: "/tmp/standalone-browser.sock",
        SYNARA_BROWSER_USE_PIPE_PATH: "/tmp/standalone-browser.sock",
        SYNARA_BROWSER_HOST_CAPABILITY: "explicit-standalone-capability-32-bytes",
        SYNARA_BROWSER_HOST_CAPABILITY_FD: "3",
      },
      backendEntry: "/repo/apps/server/dist/index.mjs",
      homeDir: "/home/alice/.synara",
      desktopBundleId: "com.emanueledipietro.synara",
      isPackaged: false,
    });

    expect(env.SYNARA_CUA_HOST_SOCKET).toBe("/tmp/standalone-cua.sock");
    expect(env.SYNARA_BROWSER_HOST_PIPE_PATH).toBe("/tmp/standalone-browser.sock");
    expect(env.SYNARA_BROWSER_USE_PIPE_PATH).toBe("/tmp/standalone-browser.sock");
    expect(env.SYNARA_BROWSER_HOST_CAPABILITY).toBe("explicit-standalone-capability-32-bytes");
    expect(env.SYNARA_BROWSER_HOST_CAPABILITY_FD).toBeUndefined();
  });

  it("treats a direct capability inside a desktop shell as explicit standalone wiring", () => {
    const env = buildDesktopServeEnv({
      baseEnv: {
        SYNARA_DESKTOP_SHUTDOWN_TOKEN: "desktop-secret",
        SYNARA_CUA_HOST_SOCKET: "/tmp/standalone-cua.sock",
        SYNARA_BROWSER_HOST_PIPE_PATH: "/tmp/standalone-browser.sock",
        SYNARA_BROWSER_USE_PIPE_PATH: "/tmp/standalone-browser.sock",
        synara_browser_host_capability: "explicit-standalone-capability-32-bytes",
      },
      backendEntry: "C:\\Synara\\server.mjs",
      homeDir: "C:\\Users\\alice\\.synara",
      desktopBundleId: "com.emanueledipietro.synara",
      isPackaged: true,
      platform: "win32",
    });

    expect(env.SYNARA_DESKTOP_SHUTDOWN_TOKEN).toBeUndefined();
    expect(env.SYNARA_CUA_HOST_SOCKET).toBe("/tmp/standalone-cua.sock");
    expect(env.SYNARA_BROWSER_HOST_PIPE_PATH).toBe("/tmp/standalone-browser.sock");
    expect(env.SYNARA_BROWSER_USE_PIPE_PATH).toBe("/tmp/standalone-browser.sock");
    expect(env.synara_browser_host_capability).toBe("explicit-standalone-capability-32-bytes");
  });

  it("strips inherited desktop computer-use authority case-insensitively on Windows", () => {
    const env = buildDesktopServeEnv({
      baseEnv: {
        synara_desktop_shutdown_token: "desktop-secret",
        SyNaRa_CuA_HoSt_SoCkEt: "/pipe/desktop-cua",
        SYNARA_BROWSER_HOST_PIPE_PATH: "/pipe/desktop-browser",
        SYNARA_BROWSER_USE_PIPE_PATH: "/pipe/desktop-browser",
      },
      backendEntry: "C:\\Synara\\server.mjs",
      homeDir: "C:\\Users\\alice\\.synara",
      desktopBundleId: "com.emanueledipietro.synara",
      isPackaged: true,
      platform: "win32",
    });

    expect(env.synara_desktop_shutdown_token).toBeUndefined();
    expect(env.SyNaRa_CuA_HoSt_SoCkEt).toBeUndefined();
    expect(env.SYNARA_BROWSER_HOST_PIPE_PATH).toBeUndefined();
    expect(env.SYNARA_BROWSER_USE_PIPE_PATH).toBeUndefined();
    expect(env.SYNARA_BROWSER_HOST_CAPABILITY).toBeUndefined();
  });

  it("adds desktop account defaults and the shell hydration marker without opting into remote connections", () => {
    const env = buildDesktopServeEnv({
      baseEnv: {},
      backendEntry: "/repo/apps/server/dist/index.mjs",
      homeDir: "/home/alice/.synara",
      desktopBundleId: "com.emanueledipietro.synara",
      isPackaged: false,
      accountUrl: "https://account.example.test",
      accountIssuer: "https://issuer.example.test/api/v1",
      shellEnvironmentHydrated: true,
    });

    expect(env.SYNARA_ACCOUNT_URL).toBe("https://account.example.test");
    expect(env.SYNARA_ACCOUNT_ISSUER).toBe("https://issuer.example.test/api/v1");
    expect(env.SYNARA_REMOTE_CONNECTIONS).toBe("0");
    expect(env[SHELL_ENVIRONMENT_HYDRATED_ENV_NAME]).toBe("1");
  });

  it("preserves account overrides and clears an unearned shell hydration marker", () => {
    const env = buildDesktopServeEnv({
      baseEnv: {
        SYNARA_ACCOUNT_URL: "https://custom-account.example.test",
        SYNARA_REMOTE_CONNECTIONS: "0",
        [SHELL_ENVIRONMENT_HYDRATED_ENV_NAME]: "1",
      },
      backendEntry: "/repo/apps/server/dist/index.mjs",
      homeDir: "/home/alice/.synara",
      desktopBundleId: "com.emanueledipietro.synara",
      isPackaged: false,
      accountUrl: "https://account.example.test",
      shellEnvironmentHydrated: false,
    });

    expect(env.SYNARA_ACCOUNT_URL).toBe("https://custom-account.example.test");
    expect(env.SYNARA_REMOTE_CONNECTIONS).toBe("0");
    expect(env[SHELL_ENVIRONMENT_HYDRATED_ENV_NAME]).toBeUndefined();
  });

  it("keeps each account issuer paired with the account URL that supplied it", () => {
    const custom = buildDesktopServeEnv({
      baseEnv: {
        SYNARA_ACCOUNT_URL: "https://custom-account.example.test",
        SYNARA_ACCOUNT_ISSUER: "https://custom-issuer.example.test/api/v1",
      },
      backendEntry: "/repo/apps/server/dist/index.mjs",
      homeDir: "/home/alice/.synara",
      desktopBundleId: "com.emanueledipietro.synara",
      isPackaged: false,
      accountUrl: "https://stable-account.example.test",
      accountIssuer: "https://stable-issuer.example.test/api/v1",
    });
    expect(custom.SYNARA_ACCOUNT_URL).toBe("https://custom-account.example.test");
    expect(custom.SYNARA_ACCOUNT_ISSUER).toBe("https://custom-issuer.example.test/api/v1");

    const strayIssuer = buildDesktopServeEnv({
      baseEnv: { SYNARA_ACCOUNT_ISSUER: "https://unrelated-issuer.example.test/api/v1" },
      backendEntry: "/repo/apps/server/dist/index.mjs",
      homeDir: "/home/alice/.synara",
      desktopBundleId: "com.emanueledipietro.synara",
      isPackaged: false,
    });
    expect(strayIssuer.SYNARA_ACCOUNT_URL).toBeUndefined();
    expect(strayIssuer.SYNARA_ACCOUNT_ISSUER).toBe("");
  });

  it("preserves an explicit remote-connections environment choice", () => {
    const env = buildDesktopServeEnv({
      baseEnv: { SYNARA_REMOTE_CONNECTIONS: "1" },
      backendEntry: "/repo/apps/server/dist/index.mjs",
      homeDir: "/home/alice/.synara",
      desktopBundleId: "com.emanueledipietro.synara",
      isPackaged: false,
    });

    expect(env.SYNARA_REMOTE_CONNECTIONS).toBe("1");
  });

  it("canonicalizes mixed-case Windows overrides instead of shadowing them", () => {
    const env = buildDesktopServeEnv({
      baseEnv: {
        synara_account_url: "https://custom-account.example.test",
        synara_remote_connections: "1",
        synara_static_dir: "C:\\Synara\\custom-static",
        uv_threadpool_size: "24",
        synara_path_hydrated: "1",
      },
      backendEntry: "C:\\Synara\\server.mjs",
      homeDir: "C:\\Users\\alice\\.synara",
      desktopBundleId: "com.emanueledipietro.synara",
      isPackaged: true,
      platform: "win32",
      accountUrl: "https://desktop-account.example.test",
      staticDir: "C:\\Users\\alice\\.synara\\static-snapshot",
      shellEnvironmentHydrated: false,
    });

    expect(env.SYNARA_ACCOUNT_URL).toBe("https://custom-account.example.test");
    expect(env.SYNARA_REMOTE_CONNECTIONS).toBe("1");
    expect(env.SYNARA_STATIC_DIR).toBe("C:\\Synara\\custom-static");
    expect(env.UV_THREADPOOL_SIZE).toBe("24");
    expect(env.synara_account_url).toBeUndefined();
    expect(env.synara_remote_connections).toBeUndefined();
    expect(env.synara_static_dir).toBeUndefined();
    expect(env.uv_threadpool_size).toBeUndefined();
    expect(env.synara_path_hydrated).toBeUndefined();
    expect(env[SHELL_ENVIRONMENT_HYDRATED_ENV_NAME]).toBeUndefined();
  });
});

describe("resolveDesktopServeExitCode", () => {
  it("maps numeric codes and termination signals", () => {
    expect(resolveDesktopServeExitCode(0, null)).toBe(0);
    expect(resolveDesktopServeExitCode(2, null)).toBe(2);
    expect(resolveDesktopServeExitCode(null, "SIGINT")).toBe(130);
    expect(resolveDesktopServeExitCode(null, "SIGTERM")).toBe(143);
    expect(resolveDesktopServeExitCode(null, null)).toBe(1);
  });
});

describe("runDesktopServeCli", () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      FS.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("passes backend args and exits when the desktop owner pipe closes", async () => {
    const dir = FS.mkdtempSync(Path.join(OS.tmpdir(), "synara-desktop-serve-cli-"));
    tempDirs.push(dir);
    const outFile = Path.join(dir, "result.json");
    const entryFile = Path.join(dir, "fake-server.mjs");
    FS.writeFileSync(
      entryFile,
      [
        'import fs from "node:fs";',
        "fs.writeFileSync(",
        `  ${JSON.stringify(outFile)},`,
        "  JSON.stringify({ argv: process.argv.slice(2), cwd: process.cwd(), runAsNode: process.env.ELECTRON_RUN_AS_NODE, checksOwner: process.env.SYNARA_DESKTOP_PARENT_STDIN }),",
        ");",
        'process.stdin.once("end", () => process.exit(7));',
        "process.stdin.resume();",
        "setTimeout(() => process.exit(2), 3000).unref();",
      ].join("\n"),
    );

    const exitCode = await new Promise<number>((resolve) => {
      const child = runDesktopServeCli({
        execPath: process.execPath,
        nodeArgs: [],
        backendEntry: entryFile,
        serveArgs: ["serve", "--port", "4012", "--no-browser"],
        cwd: dir,
        env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
        onExit: resolve,
      });
      child.stdin?.end();
    });

    expect(exitCode).toBe(7);
    const recorded = JSON.parse(FS.readFileSync(outFile, "utf8")) as {
      argv: string[];
      cwd: string;
      runAsNode: string;
      checksOwner: string;
    };
    expect(recorded.argv).toEqual(["serve", "--port", "4012", "--no-browser"]);
    expect(FS.realpathSync(recorded.cwd)).toBe(FS.realpathSync(dir));
    expect(recorded.runAsNode).toBe("1");
    expect(recorded.checksOwner).toBe("1");
  });

  it("reports spawn failure and removes the process signal handlers", async () => {
    const dir = FS.mkdtempSync(Path.join(OS.tmpdir(), "synara-desktop-serve-cli-"));
    tempDirs.push(dir);
    const beforeSigint = process.listenerCount("SIGINT");
    const beforeSigterm = process.listenerCount("SIGTERM");
    const beforeSighup = process.listenerCount("SIGHUP");
    const messages: string[] = [];

    const exitCode = await new Promise<number>((resolve) => {
      runDesktopServeCli({
        execPath: Path.join(dir, "missing-node"),
        nodeArgs: [],
        backendEntry: Path.join(dir, "missing-server.mjs"),
        serveArgs: ["serve"],
        cwd: dir,
        env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
        onExit: resolve,
        onErrorMessage: (message) => messages.push(message),
      });
    });

    expect(exitCode).toBe(1);
    expect(messages[0]).toContain("Failed to start Synara server:");
    expect(process.listenerCount("SIGINT")).toBe(beforeSigint);
    expect(process.listenerCount("SIGTERM")).toBe(beforeSigterm);
    expect(process.listenerCount("SIGHUP")).toBe(beforeSighup);
  });

  it("removes process signal handlers after the child exits", async () => {
    const dir = FS.mkdtempSync(Path.join(OS.tmpdir(), "synara-desktop-serve-cli-"));
    tempDirs.push(dir);
    const entryFile = Path.join(dir, "fake-server.mjs");
    FS.writeFileSync(entryFile, "process.exit(0);\n");
    const beforeSigint = process.listenerCount("SIGINT");
    const beforeSigterm = process.listenerCount("SIGTERM");
    const beforeSighup = process.listenerCount("SIGHUP");

    const exitCode = await new Promise<number>((resolve) => {
      runDesktopServeCli({
        execPath: process.execPath,
        nodeArgs: [],
        backendEntry: entryFile,
        serveArgs: ["serve"],
        cwd: dir,
        env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
        onExit: resolve,
      });
    });

    expect(exitCode).toBe(0);
    expect(process.listenerCount("SIGINT")).toBe(beforeSigint);
    expect(process.listenerCount("SIGTERM")).toBe(beforeSigterm);
    expect(process.listenerCount("SIGHUP")).toBe(beforeSighup);
  });

  it("registers signal handlers immediately so early signals cannot orphan the server", async () => {
    const dir = FS.mkdtempSync(Path.join(OS.tmpdir(), "synara-desktop-serve-cli-"));
    tempDirs.push(dir);
    const entryFile = Path.join(dir, "fake-server.mjs");
    FS.writeFileSync(entryFile, "setTimeout(() => process.exit(2), 5000);\n");
    const beforeSigint = process.listenerCount("SIGINT");
    const beforeSigterm = process.listenerCount("SIGTERM");
    const beforeSighup = process.listenerCount("SIGHUP");

    let child: ReturnType<typeof runDesktopServeCli> | undefined;
    const exitPromise = new Promise<number>((resolve) => {
      child = runDesktopServeCli({
        execPath: process.execPath,
        nodeArgs: [],
        backendEntry: entryFile,
        serveArgs: ["serve"],
        cwd: dir,
        env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
        onExit: resolve,
      });
    });

    expect(process.listenerCount("SIGINT")).toBe(beforeSigint + 1);
    expect(process.listenerCount("SIGTERM")).toBe(beforeSigterm + 1);
    expect(process.listenerCount("SIGHUP")).toBe(
      process.platform === "win32" ? beforeSighup : beforeSighup + 1,
    );

    child?.kill("SIGTERM");
    expect(await exitPromise).toBe(143);
    expect(process.listenerCount("SIGINT")).toBe(beforeSigint);
    expect(process.listenerCount("SIGTERM")).toBe(beforeSigterm);
    expect(process.listenerCount("SIGHUP")).toBe(beforeSighup);
  });

  it.skipIf(process.platform === "win32")(
    "maps child termination by an unhandled non-interrupt signal to a generic failure",
    async () => {
      const dir = FS.mkdtempSync(Path.join(OS.tmpdir(), "synara-desktop-serve-cli-"));
      tempDirs.push(dir);
      const entryFile = Path.join(dir, "fake-server.mjs");
      FS.writeFileSync(entryFile, 'process.kill(process.pid, "SIGHUP");\n');

      const exitCode = await new Promise<number>((resolve) => {
        runDesktopServeCli({
          execPath: process.execPath,
          nodeArgs: [],
          backendEntry: entryFile,
          serveArgs: ["serve"],
          cwd: dir,
          env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
          onExit: resolve,
        });
      });

      expect(exitCode).toBe(1);
    },
  );

  it.skipIf(process.platform === "win32")(
    "forwards each terminal SIGINT exactly once to the server process group",
    async () => {
      const dir = FS.mkdtempSync(Path.join(OS.tmpdir(), "synara-desktop-serve-cli-"));
      tempDirs.push(dir);
      const readyFile = Path.join(dir, "ready");
      const countFile = Path.join(dir, "sigint-count");
      const entryFile = Path.join(dir, "fake-server.mjs");
      const runnerFile = Path.join(dir, "runner.ts");
      const modulePath = Path.join(process.cwd(), "src", "desktopServeCli.ts");
      FS.writeFileSync(
        entryFile,
        [
          'import fs from "node:fs";',
          "let count = 0;",
          'process.on("SIGINT", () => {',
          "  count += 1;",
          `  fs.writeFileSync(${JSON.stringify(countFile)}, String(count));`,
          "  if (count === 2) setTimeout(() => process.exit(0), 50);",
          "});",
          `fs.writeFileSync(${JSON.stringify(readyFile)}, "ready");`,
          "setTimeout(() => process.exit(2), 5000);",
        ].join("\n"),
      );
      FS.writeFileSync(
        runnerFile,
        [
          `import { runDesktopServeCli } from ${JSON.stringify(modulePath)};`,
          "runDesktopServeCli({",
          "  execPath: process.execPath,",
          "  nodeArgs: [],",
          `  backendEntry: ${JSON.stringify(entryFile)},`,
          '  serveArgs: ["serve"],',
          `  cwd: ${JSON.stringify(dir)},`,
          '  env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },',
          "  onExit: (code) => process.exit(code),",
          "  onErrorMessage: (message) => console.error(message),",
          "});",
        ].join("\n"),
      );

      const bunExecutable = process.versions.bun ? process.execPath : "bun";
      const runner = spawn(bunExecutable, [runnerFile], {
        cwd: process.cwd(),
        detached: true,
        stdio: ["ignore", "pipe", "pipe"],
      });
      let runnerStderr = "";
      runner.stderr.on("data", (chunk) => {
        runnerStderr += chunk.toString();
      });
      const runnerExit = new Promise<number | null>((resolve) => {
        runner.once("exit", (code) => resolve(code));
      });

      const deadline = Date.now() + 3000;
      while (!FS.existsSync(readyFile) && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      expect(FS.existsSync(readyFile)).toBe(true);
      expect(runner.pid).toBeTypeOf("number");
      process.kill(-runner.pid!, "SIGINT");

      while (!FS.existsSync(countFile) && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      expect(FS.readFileSync(countFile, "utf8")).toBe("1");

      process.kill(-runner.pid!, "SIGINT");
      expect(await runnerExit).toBe(0);
      expect(FS.readFileSync(countFile, "utf8")).toBe("2");
      expect(runnerStderr).toBe("");
    },
  );
});
