// FILE: sshHostRuntime.ts
// Purpose: The desktop's view of each paired SSH host's runtime. It resolves the saved route,
//          starts or reuses the host's server on reconnect, remembers which version is running,
//          copies a newer runtime in the background after a desktop update, and restarts the
//          host onto that version when the user asks.
// Layer: Desktop-managed SSH hosts
// Exports: makeSshHostRuntime, SshHostRuntime, SSH_UPGRADE_DELAY_MS

import type { AccountHost } from "@synara/contracts";

import { SERVER_DESKTOP_FLAVOR } from "../betaFeatureGate";
import type { ServerConfigShape } from "../config";
import type { RemoteAccountBinding } from "../persistence/Services/RemoteHostTrust";
import {
  copySshRuntime,
  ensureSshHost,
  restartSshHost,
  SSH_RUNTIME_UPLOAD_TIMEOUT_MS,
} from "./sshBootstrap";
import {
  readSshRoute,
  sshControllerEnabled,
  sshRouteFile,
  sshScopeKey,
  writeSshRoute,
  type SshRoute,
} from "./sshTransport";

/** Wait before copying an update so it does not compete with the session that just opened. */
export const SSH_UPGRADE_DELAY_MS = 60_000;

export interface SshHostVersionStatus {
  readonly hostId: string;
  /** The runtime version the host's server runs, when this desktop started or saw it. */
  readonly running?: string;
  /** This desktop's version is on the host but the running server is older. */
  readonly updateReady: boolean;
  /** A background copy of this desktop's version is in progress. */
  readonly updating: boolean;
}

export interface SshHostRuntime {
  /** The route for an SSH-managed host, starting its server first when `signal` is given. */
  readonly route: (host: AccountHost, signal?: AbortSignal) => Promise<SshRoute | undefined>;
  readonly versions: () => readonly SshHostVersionStatus[];
  /** Stop the host's server and start it on this desktop's version. */
  readonly restart: (
    host: Pick<AccountHost, "id" | "environmentId" | "ownerUserId">,
    signal: AbortSignal,
  ) => Promise<void>;
}

export function makeSshHostRuntime(options: {
  readonly config: Pick<ServerConfigShape, "host" | "publicUrl" | "secretsDir" | "stateDir">;
  readonly desktopVersion: string;
  readonly readBinding: () => Promise<RemoteAccountBinding | undefined>;
  readonly upgradeDelayMs?: number;
}): SshHostRuntime {
  const { config, desktopVersion } = options;
  const running = new Map<string, { running: string; preferredInstalled: boolean }>();
  const updating = new Set<string>();
  // An upgrade that failed (no published runtime, unsupported host) is not retried this session.
  const failedUpgrades = new Set<string>();

  const resolve = async (host: Pick<AccountHost, "environmentId" | "ownerUserId">) => {
    if (!sshControllerEnabled(config))
      throw new Error("SSH host connections require a local Synara desktop controller.");
    const binding = await options.readBinding();
    if (!binding || host.ownerUserId !== binding.userId)
      throw new Error("The SSH host belongs to another account.");
    const routeFile = sshRouteFile(config.secretsDir, binding, host.environmentId);
    const route = await readSshRoute(routeFile);
    if (!route) throw new Error("Add the SSH alias on this desktop to connect.");
    return { route, routeFile, scopeKey: sshScopeKey(binding, SERVER_DESKTOP_FLAVOR) };
  };

  const upgradeLater = (hostId: string, route: SshRoute, routeFile: string, scopeKey: string) => {
    const attempt = `${routeFile}@${desktopVersion}`;
    if (updating.has(hostId) || failedUpgrades.has(attempt)) return;
    updating.add(hostId);
    const upgraded = { ...route, version: desktopVersion };
    const timer = setTimeout(() => {
      void copySshRuntime({
        route: upgraded,
        scopeKey,
        stateDir: config.stateDir,
        signal: AbortSignal.timeout(SSH_RUNTIME_UPLOAD_TIMEOUT_MS),
      })
        .then(async () => {
          await writeSshRoute(routeFile, upgraded);
          const status = running.get(hostId);
          if (status) running.set(hostId, { ...status, preferredInstalled: true });
        })
        .catch(() => failedUpgrades.add(attempt))
        .finally(() => updating.delete(hostId));
    }, options.upgradeDelayMs ?? SSH_UPGRADE_DELAY_MS);
    timer.unref?.();
  };

  return {
    route: async (host, signal) => {
      if (host.kind !== "ssh-managed") return undefined;
      const { route, routeFile, scopeKey } = await resolve(host);
      if (!signal) return route;
      const started = await ensureSshHost(route, scopeKey, desktopVersion, signal);
      running.set(host.id, started);
      // A server that is already running keeps the version that started it, so its agents'
      // work survives; the user restarts onto a newer version from Settings.
      if (!started.preferredInstalled) upgradeLater(host.id, route, routeFile, scopeKey);
      else if (route.version !== desktopVersion)
        await writeSshRoute(routeFile, { ...route, version: desktopVersion });
      return route;
    },
    versions: () =>
      Array.from(running, ([hostId, status]): SshHostVersionStatus => {
        const updateReady =
          status.preferredInstalled && status.running !== "" && status.running !== desktopVersion;
        return status.running
          ? { hostId, running: status.running, updateReady, updating: updating.has(hostId) }
          : { hostId, updateReady, updating: updating.has(hostId) };
      }),
    restart: async (host, signal) => {
      const { route, scopeKey } = await resolve({ ...host });
      running.set(host.id, await restartSshHost(route, scopeKey, desktopVersion, signal));
    },
  };
}
