// FILE: desktopServeCli.ts
// Purpose: Detects and dispatches `synara serve` invocations from the desktop binary.
// Layer: Desktop process startup helper
// Depends on: Node path, the shared process runtime, and shared desktop identity/runtime constants.

import type { ChildProcess } from "node:child_process";
import * as Path from "node:path";

import { CUA_HOST_SOCKET_ENV } from "@synara/shared/cuaDriverProtocol";
import { SYNARA_DESKTOP_BUNDLE_ID_ENV } from "@synara/shared/desktopIdentity";
import { DEVICE_HELPER_SOURCE_DIR_ENV } from "@synara/shared/deviceHelperCache";
import { MIGRATION_RUNTIME_SOURCE_DIGEST_ENV } from "@synara/shared/migrationRecovery";
import { spawnProcess } from "@synara/shared/processRuntime";
import {
  applyShellEnvironmentHydrationMarker,
  SHELL_ENVIRONMENT_HYDRATED_ENV_NAME,
} from "@synara/shared/shell";

const ROOT_VALUE_FLAGS = new Set([
  "--mode",
  "--port",
  "--host",
  "--home-dir",
  "--dev-url",
  "--public-url",
  "--ssh-forward-port",
  "--auth-token",
  "--token",
  "--completions",
  "--log-level",
]);

const ROOT_BOOLEAN_FLAGS = new Set([
  "--allow-insecure-remote",
  "--no-allow-insecure-remote",
  "--no-browser",
  "--browser",
  "--auto-bootstrap-project-from-cwd",
  "--no-auto-bootstrap-project-from-cwd",
  "--log-provider-events",
  "--no-log-provider-events",
  "--log-websocket-events",
  "--no-log-websocket-events",
  "--log-ws-events",
  "--no-log-ws-events",
  "--help",
  "-h",
  "--version",
]);

const DESKTOP_BACKEND_AUTHORITY_MARKERS = [
  "SYNARA_DESKTOP_PARENT_STDIN",
  "SYNARA_DESKTOP_SHUTDOWN_TOKEN",
  "SYNARA_DESKTOP_UPDATE_IPC",
] as const;

const DESKTOP_GUI_CONNECTION_ENV_KEYS = [
  "SYNARA_BROWSER_HOST_PIPE_PATH",
  "SYNARA_BROWSER_USE_PIPE_PATH",
  "SYNARA_BROWSER_HOST_CAPABILITY",
  CUA_HOST_SOCKET_ENV,
] as const;

function deleteEnvKeyCaselessly(
  env: Record<string, string | undefined>,
  key: string,
  platform: NodeJS.Platform,
): void {
  if (platform === "win32") {
    const target = key.toUpperCase();
    for (const existingKey of Object.keys(env)) {
      if (existingKey.toUpperCase() === target) {
        delete env[existingKey];
      }
    }
  } else {
    delete env[key];
  }
}

function hasEnvKeyCaselessly(
  env: Record<string, string | undefined>,
  key: string,
  platform: NodeJS.Platform,
): boolean {
  if (platform !== "win32") {
    return env[key] !== undefined;
  }
  const target = key.toUpperCase();
  return Object.keys(env).some((existingKey) => existingKey.toUpperCase() === target);
}

function envValueCaselessly(
  env: Record<string, string | undefined>,
  key: string,
  platform: NodeJS.Platform,
): string | undefined {
  if (platform !== "win32") {
    return env[key];
  }
  const target = key.toUpperCase();
  const existingKey = Object.keys(env).find((candidate) => candidate.toUpperCase() === target);
  return existingKey === undefined ? undefined : env[existingKey];
}

function setEnvKeyCaselessly(
  env: Record<string, string | undefined>,
  key: string,
  value: string,
  platform: NodeJS.Platform,
): void {
  deleteEnvKeyCaselessly(env, key, platform);
  env[key] = value;
}

function stripDesktopGuiOnlyEnvKeys(
  env: Record<string, string | undefined>,
  platform: NodeJS.Platform,
): void {
  const inheritedDesktopAuthority = DESKTOP_BACKEND_AUTHORITY_MARKERS.some((key) =>
    hasEnvKeyCaselessly(env, key, platform),
  );

  for (const key of DESKTOP_BACKEND_AUTHORITY_MARKERS) {
    deleteEnvKeyCaselessly(env, key, platform);
  }
  deleteEnvKeyCaselessly(env, "SYNARA_BROWSER_HOST_CAPABILITY_FD", platform);

  const hasExplicitCapability = Boolean(
    envValueCaselessly(env, "SYNARA_BROWSER_HOST_CAPABILITY", platform)?.trim(),
  );
  if (inheritedDesktopAuthority && !hasExplicitCapability) {
    for (const key of DESKTOP_GUI_CONNECTION_ENV_KEYS) {
      deleteEnvKeyCaselessly(env, key, platform);
    }
  }
}

function userArgsFromElectronArgv(
  argv: ReadonlyArray<string>,
  isPackaged: boolean,
): ReadonlyArray<string> {
  if (isPackaged) {
    return argv.slice(1);
  }

  for (let index = 1; index < argv.length; index += 1) {
    const token = argv[index];
    if (token === undefined) {
      break;
    }
    if (token === "--") {
      return [];
    }
    if (token.startsWith("-")) {
      continue;
    }
    return argv.slice(index + 1);
  }

  return [];
}

/**
 * Extracts CLI arguments when the desktop executable is invoked as `synara serve ...`.
 *
 * Returns `null` for ordinary GUI launches, Chromium flags, or non-`serve` arguments so
 * normal desktop startup is unaffected.
 */
export function extractDesktopServeCliArgs(
  argv: ReadonlyArray<string>,
  isPackaged: boolean,
): ReadonlyArray<string> | null {
  const userArgs = userArgsFromElectronArgv(argv, isPackaged);
  if (userArgs.length === 0) {
    return null;
  }

  let index = 0;
  while (index < userArgs.length) {
    const token = userArgs[index];
    if (token === undefined) {
      return null;
    }
    if (token === "serve") {
      return userArgs;
    }
    if (token === "--" || !token.startsWith("-")) {
      return null;
    }

    const equalsIndex = token.indexOf("=");
    if (equalsIndex > 0) {
      const flagName = token.slice(0, equalsIndex);
      if (ROOT_VALUE_FLAGS.has(flagName) || ROOT_BOOLEAN_FLAGS.has(flagName)) {
        index += 1;
        continue;
      }
      return null;
    }

    if (ROOT_BOOLEAN_FLAGS.has(token)) {
      index += 1;
      continue;
    }
    if (ROOT_VALUE_FLAGS.has(token)) {
      index += 2;
      continue;
    }
    return null;
  }

  return null;
}

export interface BuildDesktopServeEnvInput {
  readonly baseEnv: NodeJS.ProcessEnv;
  readonly backendEntry: string;
  readonly homeDir: string;
  readonly desktopBundleId: string;
  readonly isPackaged: boolean;
  readonly platform?: NodeJS.Platform;
  readonly resourcesPath?: string;
  readonly staticDir?: string | null;
  readonly migrationSourceDigest?: string | null;
  readonly compileCacheEnv?: NodeJS.ProcessEnv;
  readonly accountUrl?: string | undefined;
  readonly accountIssuer?: string | undefined;
  readonly shellEnvironmentHydrated?: boolean;
}

export function buildDesktopServeEnv(input: BuildDesktopServeEnvInput): NodeJS.ProcessEnv {
  const platform = input.platform ?? process.platform;
  const env: NodeJS.ProcessEnv = {
    ...input.baseEnv,
    ...input.compileCacheEnv,
  };

  setEnvKeyCaselessly(env, "ELECTRON_RUN_AS_NODE", "1", platform);
  setEnvKeyCaselessly(env, "SYNARA_SERVER_ENTRY", input.backendEntry, platform);
  setEnvKeyCaselessly(
    env,
    "UV_THREADPOOL_SIZE",
    envValueCaselessly(input.baseEnv, "UV_THREADPOOL_SIZE", platform)?.trim() || "16",
    platform,
  );
  setEnvKeyCaselessly(env, "SYNARA_MODE", "web", platform);
  setEnvKeyCaselessly(env, "SYNARA_HOME", input.homeDir, platform);
  setEnvKeyCaselessly(env, SYNARA_DESKTOP_BUNDLE_ID_ENV, input.desktopBundleId, platform);

  const inheritedAccountUrl = envValueCaselessly(input.baseEnv, "SYNARA_ACCOUNT_URL", platform);
  const inheritedAccountIssuer = envValueCaselessly(
    input.baseEnv,
    "SYNARA_ACCOUNT_ISSUER",
    platform,
  );
  if (inheritedAccountUrl?.trim()) {
    setEnvKeyCaselessly(env, "SYNARA_ACCOUNT_URL", inheritedAccountUrl, platform);
    setEnvKeyCaselessly(
      env,
      "SYNARA_ACCOUNT_ISSUER",
      inheritedAccountIssuer?.trim() || "",
      platform,
    );
  } else if (input.accountUrl) {
    setEnvKeyCaselessly(env, "SYNARA_ACCOUNT_URL", input.accountUrl, platform);
    setEnvKeyCaselessly(env, "SYNARA_ACCOUNT_ISSUER", input.accountIssuer?.trim() || "", platform);
  } else {
    setEnvKeyCaselessly(env, "SYNARA_ACCOUNT_ISSUER", "", platform);
  }
  const inheritedRemoteConnections = envValueCaselessly(
    input.baseEnv,
    "SYNARA_REMOTE_CONNECTIONS",
    platform,
  );
  setEnvKeyCaselessly(
    env,
    "SYNARA_REMOTE_CONNECTIONS",
    inheritedRemoteConnections?.trim() || "0",
    platform,
  );
  const inheritedStaticDir = envValueCaselessly(input.baseEnv, "SYNARA_STATIC_DIR", platform);
  if (inheritedStaticDir?.trim()) {
    setEnvKeyCaselessly(env, "SYNARA_STATIC_DIR", inheritedStaticDir, platform);
  } else if (input.staticDir) {
    setEnvKeyCaselessly(env, "SYNARA_STATIC_DIR", input.staticDir, platform);
  }

  if (input.migrationSourceDigest) {
    env[MIGRATION_RUNTIME_SOURCE_DIGEST_ENV] = input.migrationSourceDigest;
  }

  if (input.isPackaged && input.resourcesPath) {
    env[DEVICE_HELPER_SOURCE_DIR_ENV] = Path.join(input.resourcesPath, "device-helper");
    env.SYNARA_CLOUDFLARED_PATH = Path.join(
      input.resourcesPath,
      "cloudflared",
      platform === "win32" ? "cloudflared.exe" : "cloudflared",
    );
  }

  stripDesktopGuiOnlyEnvKeys(env, platform);
  deleteEnvKeyCaselessly(env, SHELL_ENVIRONMENT_HYDRATED_ENV_NAME, platform);
  return applyShellEnvironmentHydrationMarker(env, input.shellEnvironmentHydrated === true);
}

export function resolveDesktopServeExitCode(
  code: number | null,
  signal: NodeJS.Signals | null,
): number {
  if (typeof code === "number") {
    return code;
  }
  if (signal === "SIGINT") {
    return 130;
  }
  if (signal === "SIGTERM") {
    return 143;
  }
  return 1;
}

export interface RunDesktopServeCliInput {
  readonly execPath: string;
  readonly nodeArgs: ReadonlyArray<string>;
  readonly backendEntry: string;
  readonly serveArgs: ReadonlyArray<string>;
  readonly cwd: string;
  readonly env: NodeJS.ProcessEnv;
  readonly onExit: (exitCode: number) => void;
  readonly onErrorMessage?: (message: string) => void;
}

export function runDesktopServeCli(input: RunDesktopServeCliInput): ChildProcess {
  const env = { ...input.env };
  setEnvKeyCaselessly(env, "SYNARA_DESKTOP_PARENT_STDIN", "1", process.platform);
  const child = spawnProcess(
    input.execPath,
    [...input.nodeArgs, input.backendEntry, ...input.serveArgs],
    {
      cwd: input.cwd,
      env,
      // EOF tears down the backend if the Electron owner quits or dies.
      stdio: ["pipe", "inherit", "inherit"],
      ownProcessGroup: true,
    },
  );

  let settled = false;
  const forwardSignal = (signal: NodeJS.Signals) => {
    if (child.exitCode === null && child.signalCode === null) {
      try {
        if (process.platform !== "win32" && child.pid !== undefined) {
          process.kill(-child.pid, signal);
        } else {
          child.kill(signal);
        }
      } catch {
        // Child exited concurrently.
      }
    }
  };
  const onSigint = () => forwardSignal("SIGINT");
  const onSigterm = () => forwardSignal("SIGTERM");
  const onSighup = () => forwardSignal("SIGHUP");
  const handlesSighup = process.platform !== "win32";
  let signalHandlersInstalled = false;

  const installSignalHandlers = () => {
    if (settled || signalHandlersInstalled) return;
    signalHandlersInstalled = true;
    process.on("SIGINT", onSigint);
    process.on("SIGTERM", onSigterm);
    if (handlesSighup) {
      process.on("SIGHUP", onSighup);
    }
  };

  const cleanup = () => {
    if (!signalHandlersInstalled) return;
    signalHandlersInstalled = false;
    process.off("SIGINT", onSigint);
    process.off("SIGTERM", onSigterm);
    if (handlesSighup) {
      process.off("SIGHUP", onSighup);
    }
  };

  installSignalHandlers();

  child.once("error", (error) => {
    if (settled) return;
    settled = true;
    cleanup();
    input.onErrorMessage?.(`Failed to start Synara server: ${error.message}`);
    input.onExit(1);
  });

  child.once("exit", (code, signal) => {
    if (settled) return;
    settled = true;
    cleanup();
    input.onExit(resolveDesktopServeExitCode(code, signal));
  });

  return child;
}
