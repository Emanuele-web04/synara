// FILE: sshHostRuntime.ts
// Purpose: The desktop's view of the SSH hosts it manages (ADR 0017). It lists them from local
//          records, dials each one over `ssh -W` with the host's SSH capability, checks Alto with
//          the account API before every dial and while connected, starts or reuses the host's
//          server, copies a newer runtime in the background after a desktop update, and
//          restarts the host onto it when the user asks.
// Layer: Desktop-managed SSH hosts (controller side)
// Exports: makeSshHostRuntime, SshHostRuntime, SSH_UPGRADE_DELAY_MS, SSH_ENTITLEMENT_RECHECK_MS

import { setTimeout as delay } from "node:timers/promises";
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
  mutateSshHostRecord,
  sameBinding,
  type SshHostRecord,
  sshHostAsAccountHost,
  sshHostId,
} from "./sshHostRecords";
import {
  sshCapabilityHeader,
  SSH_TRUSTED_RPC_PATH,
  SSH_TRUSTED_SESSION_SECONDS,
  SSH_TRUSTED_WS_PER_MESSAGE_DEFLATE,
} from "./sshTrustedProtocol";
import {
  openSshStream,
  sshControllerEnabled,
  sshRouteFile,
  sshScopeKey,
  type SshRoute,
} from "./sshTransport";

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
    readonly binding?: RemoteAccountBinding;
    readonly alias: string;
    readonly route: SshHostRecord["port"];
    readonly client: WsBootstrapNegotiateInput;
    readonly signal: AbortSignal;
  }) => Promise<{ readonly hostId: string; readonly environmentId: string }>;
  /** Forget a host and rotate its capability so a copy read earlier stops working. */
  readonly forget: (environmentId: string, signal: AbortSignal) => Promise<void>;
  readonly versions: () => Promise<readonly SshHostVersionStatus[]>;
  readonly restart: (hostId: string, signal: AbortSignal) => Promise<void>;
  /** Fails unless the signed-in account may use remote access now. */
  readonly requireEntitlement: (expected: RemoteAccountBinding) => Promise<void>;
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
  const updating = new Map<string, AbortController>();
  // An upgrade that failed (no published runtime, unsupported host) is not retried this session.
  const failedUpgrades = new Set<string>();
  const recordKey = (entry: SshHostRecord) =>
    sshRouteFile(config.secretsDir, entry.binding, entry.environmentId);
  const update = (
    original: SshHostRecord,
    patch: Partial<Pick<SshHostRecord, "desired" | "version">>,
  ) =>
    mutateSshHostRecord(config.secretsDir, original.binding, original.environmentId, (latest) =>
      latest &&
      latest.addedAt === original.addedAt &&
      latest.alias === original.alias &&
      latest.port === original.port
        ? { ...latest, ...patch }
        : latest,
    );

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

  const assertBinding = async (expected: RemoteAccountBinding) => {
    if (!sameBinding(expected, await binding()))
      throw new RemoteHostTrustError("The signed-in account changed during SSH setup.");
  };
  const requireEntitlement = async (expected: RemoteAccountBinding) => {
    await assertBinding(expected);
    await options.remoteEntitlement();
    await assertBinding(expected);
  };

  const upgradeLater = (current: SshHostRecord, scope: string) => {
    const key = recordKey(current);
    const attempt = key + current.addedAt;
    if (updating.has(key) || failedUpgrades.has(attempt)) return;
    const controller = new AbortController();
    updating.set(key, controller);
    const copy = async () => {
      await delay(options.upgradeDelayMs ?? SSH_UPGRADE_DELAY_MS, undefined, {
        signal: controller.signal,
        ref: false,
      });
      await requireEntitlement(current.binding);
      await copySshRuntime({
        route: { ...current, version: desktopVersion },
        scopeKey: scope,
        stateDir: config.stateDir,
        signal: AbortSignal.any([
          controller.signal,
          AbortSignal.timeout(SSH_RUNTIME_UPLOAD_TIMEOUT_MS),
        ]),
      });
      controller.signal.throwIfAborted();
      await update(current, { version: desktopVersion });
      const status = running.get(key);
      if (status && !controller.signal.aborted)
        running.set(key, { ...status, preferredInstalled: true });
    };
    void copy()
      .catch(() => {
        if (!controller.signal.aborted) failedUpgrades.add(attempt);
      })
      .finally(() => {
        if (updating.get(key) === controller) updating.delete(key);
      });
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
      perMessageDeflate: SSH_TRUSTED_WS_PER_MESSAGE_DEFLATE,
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
    route: SshHostRecord,
    onEntitlementLost: () => void,
  ): DialedSession => {
    // Re-check Alto while connected; a refusal closes the session (ADR 0017).
    const recheck = setInterval(() => {
      void requireEntitlement(route.binding).catch(() => {
        if (opened.socket.readyState === WebSocket.OPEN) onEntitlementLost();
      });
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
      await update(found, { desired });
    },
    dial: async (hostId, client, signal, dialOptions) => {
      const { record: found, binding: current } = await record(hostId);
      await requireEntitlement(current);
      const scope = scopeKey(current);
      if (dialOptions.start) {
        const started = await ensureSshHost(found, scope, desktopVersion, signal);
        running.set(recordKey(found), started);
        if (!started.preferredInstalled) upgradeLater(found, scope);
        else if (found.version !== desktopVersion) await update(found, { version: desktopVersion });
      }
      const opened = await openSession(found, scope, client, signal);
      if (opened.environmentId !== found.environmentId) {
        opened.socket.terminate();
        throw new RemoteHostTrustError(
          "A different Synara runtime answered on this SSH host. Add the host again.",
        );
      }
      try {
        await assertBinding(current);
      } catch (error) {
        opened.socket.terminate();
        throw error;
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
    add: async ({ alias, route, client, signal, binding: expected }) => {
      const current = expected ?? (await binding());
      await requireEntitlement(current);
      const scope = scopeKey(current);
      const draft = { alias, port: route, version: desktopVersion };
      const started = await ensureSshHost(draft, scope, desktopVersion, signal);
      const opened = await openSession(draft, scope, client, signal);
      opened.socket.close(1000, "SSH host recorded");
      const now = new Date().toISOString();
      await assertBinding(current);
      if (opened.environmentId === current.controllerEnvironmentId)
        throw new RemoteHostTrustError("Select a different SSH host.");
      await mutateSshHostRecord(config.secretsDir, current, opened.environmentId, (existing) => ({
        ...draft,
        environmentId: opened.environmentId,
        label: existing?.label ?? alias,
        desired: true,
        addedAt: existing?.addedAt ?? now,
        platform: started.platform,
        binding: current,
      }));
      const hostId = sshHostId(opened.environmentId);
      running.set(sshRouteFile(config.secretsDir, current, opened.environmentId), started);
      return { hostId, environmentId: opened.environmentId };
    },
    forget: async (environmentId, signal) => {
      const current = await binding();
      const found = await mutateSshHostRecord(
        config.secretsDir,
        current,
        environmentId,
        () => undefined,
      );
      if (!found) return;
      const key = recordKey(found);
      updating.get(key)?.abort();
      updating.delete(key);
      failedUpgrades.delete(key + found.addedAt);
      running.delete(key);
      // Best effort: an unreachable host keeps its old capability until it is next reachable.
      await rotateSshCapability(found, scopeKey(current), signal).catch(() => {});
    },
    versions: async () =>
      (await records()).flatMap((entry): SshHostVersionStatus[] => {
        const key = recordKey(entry);
        const status = running.get(key);
        if (!status) return [];
        const hostId = sshHostId(entry.environmentId);
        const updateReady =
          status.preferredInstalled && status.running !== "" && status.running !== desktopVersion;
        return [
          status.running
            ? { hostId, running: status.running, updateReady, updating: updating.has(key) }
            : { hostId, updateReady, updating: updating.has(key) },
        ];
      }),
    restart: async (hostId, signal) => {
      const { record: found, binding: current } = await record(hostId);
      running.set(
        recordKey(found),
        await restartSshHost(found, scopeKey(current), desktopVersion, signal),
      );
    },
    requireEntitlement,
  };
}
