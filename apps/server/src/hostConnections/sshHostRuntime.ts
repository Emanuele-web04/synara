// FILE: sshHostRuntime.ts
// Purpose: The desktop's view of the SSH hosts it manages (ADR 0017). It lists them from local
//          records, dials each one over `ssh -W` with the host's SSH capability, checks Alto with
//          the account API before every dial and while connected, starts or reuses the host's
//          server, copies a newer runtime in the background after a desktop update, and
//          restarts the host onto it when the user asks.
// Layer: Desktop-managed SSH hosts (controller side)
// Exports: makeSshHostRuntime, SshHostRuntime, SSH_UPGRADE_DELAY_MS, SSH_ENTITLEMENT_RECHECK_MS

import type {
  AccountHost,
  DesiredHostConnection,
  PairedHost,
  WsBootstrapNegotiateInput,
} from "@synara/contracts";
import { WsBootstrapNegotiateResult } from "@synara/contracts";
import { Schema } from "effect";
import WebSocket from "ws";

import { SERVER_DESKTOP_FLAVOR } from "../betaFeatureGate";
import type { ServerConfigShape } from "../config";
import { MAX_WEBSOCKET_MESSAGE_BYTES } from "../nodeHttpServer";
import type { RemoteAccountBinding } from "../persistence/Services/RemoteHostTrust";
import { RemoteHostTrustError } from "./failure";
import { type DialedSession, exchangeRemoteFrame, HostDialError } from "./dialer";
import { RemoteResourcePool } from "./resourcePool";
import {
  copySshRuntime,
  ensureSshHost,
  readSshCapability,
  restartSshHost,
  rotateSshCapability,
  type SshEnsureResult,
  SSH_RUNTIME_UPLOAD_TIMEOUT_MS,
} from "./sshBootstrap";
import {
  isSshHostId,
  listSshHostRecords,
  readSshHostRecord,
  removeSshHostRecord,
  type SshHostRecord,
  sshHostAsAccountHost,
  sshHostId,
  writeSshHostRecord,
} from "./sshHostRecords";
import {
  sshCapabilityHeader,
  SSH_TRUSTED_RPC_PATH,
  SSH_TRUSTED_SESSION_SECONDS,
} from "./sshTrustedProtocol";
import { openSshStream, sshControllerEnabled, sshScopeKey, type SshRoute } from "./sshTransport";

/** Wait before copying an update so it does not compete with the session that just opened. */
export const SSH_UPGRADE_DELAY_MS = 60_000;
/** How often a connected SSH host re-checks the account's remote entitlement. */
export const SSH_ENTITLEMENT_RECHECK_MS = 60_000;

export interface SshHostVersionStatus {
  readonly hostId: string;
  readonly running?: string;
  readonly updateReady: boolean;
  readonly updating: boolean;
}

export interface SshHostRuntime {
  readonly isSshHost: (hostId: string) => boolean;
  readonly listHosts: () => Promise<readonly AccountHost[]>;
  readonly listPaired: () => Promise<readonly PairedHost[]>;
  readonly listDesired: () => Promise<readonly DesiredHostConnection[]>;
  readonly setDesired: (hostId: string, desired: boolean) => Promise<void>;
  /** Open a bridged session. `start` runs the host's server first (a fresh connect). */
  readonly dial: (
    hostId: string,
    client: WsBootstrapNegotiateInput,
    signal: AbortSignal,
    options: { readonly start: boolean; readonly onEntitlementLost: () => void },
  ) => Promise<DialedSession>;
  readonly resourcePool: (hostId: string, session: DialedSession) => Promise<RemoteResourcePool>;
  /** Record a host after setup. The first dial confirms its environment id. */
  readonly add: (input: {
    readonly alias: string;
    readonly route: SshHostRecord["port"];
    readonly client: WsBootstrapNegotiateInput;
    readonly signal: AbortSignal;
  }) => Promise<{ readonly hostId: string; readonly environmentId: string }>;
  /** Forget a host and rotate its capability so a copy read earlier stops working. */
  readonly forget: (environmentId: string, signal: AbortSignal) => Promise<void>;
  readonly versions: () => readonly SshHostVersionStatus[];
  readonly restart: (hostId: string, signal: AbortSignal) => Promise<void>;
  /** Fails unless the signed-in account may use remote access now. */
  readonly requireEntitlement: () => Promise<void>;
}

export function makeSshHostRuntime(options: {
  readonly config: Pick<ServerConfigShape, "host" | "publicUrl" | "secretsDir" | "stateDir">;
  readonly desktopVersion: string;
  readonly readBinding: () => Promise<RemoteAccountBinding | undefined>;
  readonly remoteEntitlement: () => Promise<{ readonly leaseSeconds: number }>;
  readonly upgradeDelayMs?: number;
  readonly entitlementRecheckMs?: number;
}): SshHostRuntime {
  const { config, desktopVersion } = options;
  const running = new Map<string, SshEnsureResult>();
  const updating = new Set<string>();
  // An upgrade that failed (no published runtime, unsupported host) is not retried this session.
  const failedUpgrades = new Set<string>();
  let entitledUntil = 0;

  const binding = async () => {
    if (!sshControllerEnabled(config)) throw new Error("Desktop SSH is unavailable.");
    const current = await options.readBinding();
    if (!current) throw new RemoteHostTrustError("Sign in to use SSH hosts.");
    return current;
  };
  const scopeKey = (current: RemoteAccountBinding) => sshScopeKey(current, SERVER_DESKTOP_FLAVOR);
  const records = async () =>
    sshControllerEnabled(config)
      ? await options
          .readBinding()
          .then((current) => (current ? listSshHostRecords(config.secretsDir, current) : []))
      : [];
  const record = async (hostId: string) => {
    if (!isSshHostId(hostId)) throw new RemoteHostTrustError("That is not an SSH host.");
    const current = await binding();
    const found = await readSshHostRecord(config.secretsDir, current, hostId.slice("ssh:".length));
    if (!found) throw new RemoteHostTrustError("Add the SSH host on this desktop to connect.");
    return { record: found, binding: current };
  };

  const requireEntitlement = async () => {
    if (Date.now() < entitledUntil) return;
    const { leaseSeconds } = await options.remoteEntitlement();
    entitledUntil = Date.now() + Math.min(leaseSeconds, 300) * 1_000;
  };

  const upgradeLater = (hostId: string, current: SshHostRecord, scope: string) => {
    const attempt = `${hostId}@${desktopVersion}`;
    if (updating.has(hostId) || failedUpgrades.has(attempt)) return;
    updating.add(hostId);
    const upgraded = { ...current, version: desktopVersion };
    const timer = setTimeout(() => {
      void copySshRuntime({
        route: upgraded,
        scopeKey: scope,
        stateDir: config.stateDir,
        signal: AbortSignal.timeout(SSH_RUNTIME_UPLOAD_TIMEOUT_MS),
      })
        .then(async () => {
          await writeSshHostRecord(config.secretsDir, upgraded);
          const status = running.get(hostId);
          if (status) running.set(hostId, { ...status, preferredInstalled: true });
        })
        .catch(() => failedUpgrades.add(attempt))
        .finally(() => updating.delete(hostId));
    }, options.upgradeDelayMs ?? SSH_UPGRADE_DELAY_MS);
    timer.unref?.();
  };

  /** Open the bridged session over a fresh `ssh -W` stream with a freshly read capability. */
  const openSession = async (
    route: SshRoute,
    scope: string,
    client: WsBootstrapNegotiateInput,
    signal: AbortSignal,
  ) => {
    const capability = await readSshCapability(route, scope, signal);
    const socket = new WebSocket(`ws://127.0.0.1:${route.port}${SSH_TRUSTED_RPC_PATH}`, {
      createConnection: () => openSshStream(route),
      headers: { authorization: sshCapabilityHeader(capability) },
      perMessageDeflate: false,
      maxPayload: MAX_WEBSOCKET_MESSAGE_BYTES,
      handshakeTimeout: 15_000,
    });
    try {
      await new Promise<void>((resolve, reject) => {
        const abort = () => reject(new Error("SSH connection cancelled"));
        signal.addEventListener("abort", abort, { once: true });
        socket.once("open", () => {
          signal.removeEventListener("abort", abort);
          resolve();
        });
        socket.once("unexpected-response", (_request, response) =>
          reject(
            new HostDialError("The SSH host refused this desktop's session key", {
              stage: "handshake",
              closeCode: response.statusCode ?? 0,
            }),
          ),
        );
        socket.once("error", reject);
      });
      const ready = await exchangeRemoteFrame(
        socket,
        { v: 1, type: "session_authorize", client },
        "session_ready",
        signal,
      );
      const compatibility = Schema.decodeUnknownSync(WsBootstrapNegotiateResult)(
        ready.compatibility,
      );
      if (typeof ready.environmentId !== "string")
        throw new Error("The SSH host did not identify itself.");
      return { socket, compatibility, environmentId: ready.environmentId };
    } catch (error) {
      socket.terminate();
      throw error;
    }
  };

  const session = (
    opened: Awaited<ReturnType<typeof openSession>>,
    route: SshRoute,
    onEntitlementLost: () => void,
  ): DialedSession => {
    // Re-check Alto while connected; a refusal closes the session (ADR 0017).
    const recheck = setInterval(() => {
      entitledUntil = 0;
      void requireEntitlement().catch(onEntitlementLost);
    }, options.entitlementRecheckMs ?? SSH_ENTITLEMENT_RECHECK_MS);
    recheck.unref?.();
    opened.socket.once("close", () => clearInterval(recheck));
    return {
      socket: opened.socket,
      compatibility: opened.compatibility,
      environmentId: opened.environmentId,
      transport: "ssh",
      // The capability never leaves this module; the registry only needs an expiry to renew.
      credential: "",
      credentialExpiresAtSeconds: Math.floor(Date.now() / 1000) + SSH_TRUSTED_SESSION_SECONDS - 120,
      race: {
        outcome: "reachable",
        candidate: { kind: "ssh", url: `ssh://${route.alias}`, label: route.alias },
        attempts: [],
      },
    };
  };

  return {
    isSshHost: isSshHostId,
    listHosts: async () => (await records()).map(sshHostAsAccountHost),
    listPaired: async () =>
      (await records()).map((entry) => ({
        hostId: sshHostId(entry.environmentId),
        environmentId: entry.environmentId,
      })),
    listDesired: async () =>
      (await records())
        .filter((entry) => entry.desired)
        .map((entry) => ({
          hostId: sshHostId(entry.environmentId),
          environmentId: entry.environmentId,
          label: entry.label,
        })),
    setDesired: async (hostId, desired) => {
      const { record: found } = await record(hostId);
      if (found.desired !== desired)
        await writeSshHostRecord(config.secretsDir, { ...found, desired });
    },
    dial: async (hostId, client, signal, dialOptions) => {
      const { record: found, binding: current } = await record(hostId);
      await requireEntitlement();
      const scope = scopeKey(current);
      if (dialOptions.start) {
        const started = await ensureSshHost(found, scope, desktopVersion, signal);
        running.set(hostId, started);
        if (!started.preferredInstalled) upgradeLater(hostId, found, scope);
        else if (found.version !== desktopVersion)
          await writeSshHostRecord(config.secretsDir, { ...found, version: desktopVersion });
      }
      const opened = await openSession(found, scope, client, signal);
      if (opened.environmentId !== found.environmentId) {
        opened.socket.terminate();
        throw new RemoteHostTrustError(
          "A different Synara runtime answered on this SSH host. Add the host again.",
        );
      }
      return session(opened, found, dialOptions.onEntitlementLost);
    },
    resourcePool: async (hostId, dialed) => {
      const { record: found, binding: current } = await record(hostId);
      const capability = await readSshCapability(
        found,
        scopeKey(current),
        AbortSignal.timeout(30_000),
      );
      return new RemoteResourcePool({
        channel: {
          environmentId: found.environmentId,
          expiresAtSeconds: dialed.credentialExpiresAtSeconds,
          open: async () => openSshStream(found),
          authorize: async () => ({ authorization: sshCapabilityHeader(capability) }),
        },
      });
    },
    add: async ({ alias, route, client, signal }) => {
      const current = await binding();
      await requireEntitlement();
      const scope = scopeKey(current);
      const draft = { alias, port: route, version: desktopVersion };
      const started = await ensureSshHost(draft, scope, desktopVersion, signal);
      const opened = await openSession(draft, scope, client, signal);
      opened.socket.close(1000, "SSH host recorded");
      const now = new Date().toISOString();
      const existing = await readSshHostRecord(config.secretsDir, current, opened.environmentId);
      await writeSshHostRecord(config.secretsDir, {
        ...draft,
        environmentId: opened.environmentId,
        label: existing?.label ?? alias,
        desired: true,
        addedAt: existing?.addedAt ?? now,
        binding: current,
      });
      const hostId = sshHostId(opened.environmentId);
      running.set(hostId, started);
      return { hostId, environmentId: opened.environmentId };
    },
    forget: async (environmentId, signal) => {
      const current = await binding();
      const found = await readSshHostRecord(config.secretsDir, current, environmentId);
      if (!found) return;
      await removeSshHostRecord(config.secretsDir, current, environmentId);
      running.delete(sshHostId(environmentId));
      // Best effort: an unreachable host keeps its old capability until it is next reachable.
      await rotateSshCapability(found, scopeKey(current), signal).catch(() => {});
    },
    versions: () =>
      Array.from(running, ([hostId, status]): SshHostVersionStatus => {
        const updateReady =
          status.preferredInstalled && status.running !== "" && status.running !== desktopVersion;
        return status.running
          ? { hostId, running: status.running, updateReady, updating: updating.has(hostId) }
          : { hostId, updateReady, updating: updating.has(hostId) };
      }),
    restart: async (hostId, signal) => {
      const { record: found, binding: current } = await record(hostId);
      running.set(hostId, await restartSshHost(found, scopeKey(current), desktopVersion, signal));
    },
    requireEntitlement,
  };
}
