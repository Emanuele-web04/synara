import { accountStateDirectory } from "../accountAuth";
import { createServerAccountClient } from "../accountHttp";
import { mintHostProof, readHostIdentity } from "../hostIdentity";
import { randomUUID, X509Certificate } from "node:crypto";
import { loadJose } from "../lazyJose";
import {
  EnvironmentId,
  WsRpcError,
  type RemoteAccessRequest,
  type RemoteAccessResult,
  type RemotePairingBundle,
} from "@synara/contracts";
import { desktopFlavorFromBundleId } from "@synara/shared/betaFeatures";
import { version as serverVersion } from "../../package.json" with { type: "json" };
import { Effect } from "effect";
import { SERVER_DESKTOP_FLAVOR } from "../betaFeatureGate";
import {
  copySshRuntime,
  probeSshHost,
  provisionSshHost,
  type SshRuntimeCopyPhase,
} from "../hostConnections/sshBootstrap";
import type { SshHostRuntime } from "../hostConnections/sshHostRuntime";

import {
  forgetSshRoute,
  listSshHosts,
  newSshRoute,
  sshControllerEnabled,
  sshRouteFile,
  sshScopeKey,
  writeSshRoute,
  type SshRoute,
} from "../hostConnections/sshTransport";
import { accountApiIssuer, readAccountFile, withFreshAccessToken } from "../accountAuth";
import { AccountDeviceKeyRevokedError } from "../accountDeviceRegistration";
import type { HostsAccountSession } from "../accountSession";
import type { AuthControlPlaneShape } from "../auth/Services/AuthControlPlane";
import type { ServerConfigShape } from "../config";
import type { ServerEnvironmentShape } from "../environment/Services/ServerEnvironment";
import type { HostConnectionRegistry } from "../hostConnections/registry";
import type { RemoteDeviceTrustRepositoryShape } from "../persistence/Services/RemoteDeviceTrust";
import type {
  RemoteAccountBinding,
  RemoteHostTrustRepositoryShape,
} from "../persistence/Services/RemoteHostTrust";
import { requireRemoteConnections } from "../remoteFeaturePolicy";
import {
  initializeRemoteTlsIdentity,
  loadRemoteTlsIdentity,
  remoteTlsAnchor,
  remoteTlsIdentityPath,
  remoteTlsRootNeedsRepair,
  resetRemoteTlsIdentity,
} from "../remoteTransport/certificates";
import { pairRemoteHost } from "./client";

export interface RemoteAccessManagementOptions {
  readonly config: ServerConfigShape;
  readonly environment: ServerEnvironmentShape;
  readonly control: AuthControlPlaneShape;
  readonly devices: RemoteDeviceTrustRepositoryShape;
  readonly hosts: RemoteHostTrustRepositoryShape;
  readonly account: HostsAccountSession;
  readonly connections: HostConnectionRegistry;
  /** Absent where this server cannot control SSH hosts. */
  readonly sshHosts?: SshHostRuntime;
}
export type RemoteAccessManagement = (
  request: RemoteAccessRequest,
  signal: AbortSignal,
) => Promise<RemoteAccessResult>;

const DEVICE_RECOVERY_TTL_MS = 5 * 60_000;

interface SshCopyProgress {
  phase?: SshRuntimeCopyPhase;
  doneBytes: number;
  totalBytes?: number | undefined;
}

export function makeRemoteAccessManagement(
  options: RemoteAccessManagementOptions,
): RemoteAccessManagement {
  const pairing = new Map<string, { lifetime: AbortController; settled: Promise<void> }>();
  const sshSetups = new Set<string>();
  const sshCopies = new Map<string, SshCopyProgress>();
  const previews = new Map<
    string,
    { bundle: RemotePairingBundle; binding: string; deviceJkt: string }
  >();
  let recovery:
    | {
        id: string;
        accountUrl: string;
        binding: string;
        revokedJkt: string;
        expiresAt: number;
      }
    | undefined;
  let recovering = false;
  let recoveryGeneration = 0;
  const assertRecoveryGeneration = (generation: number) => {
    if (generation !== recoveryGeneration)
      throw new WsRpcError({
        message: "Device registration changed. Select Find computer to check again.",
      });
  };
  const readContext = async () => {
    const account = await readAccountFile(
      accountStateDirectory(options.config.baseDir, options.config.devUrl),
    );
    if (!account?.userId || !account.organizationId)
      throw new Error("Sign in to manage remote access");
    const local = await Effect.runPromise(options.environment.getDescriptor);
    const binding: RemoteAccountBinding = {
      controllerEnvironmentId: local.environmentId,
      accountAuthority: accountApiIssuer(account.accountUrl),
      userId: account.userId,
      organizationId: account.organizationId,
    };
    return { account, local, binding };
  };
  return async (request, signal) => {
    requireRemoteConnections(options.config.stateDir);
    const generation = recoveryGeneration;
    const { account, local, binding } = await readContext();
    if (request.operation === "list-ssh-aliases") {
      if (!sshControllerEnabled(options.config)) throw new Error("Desktop SSH is unavailable.");
      return { kind: "ssh-aliases", hosts: await listSshHosts(signal, request.only) };
    }
    if (request.operation === "probe-ssh-host") {
      if (!sshControllerEnabled(options.config)) throw new Error("Desktop SSH is unavailable.");
      const scopeKey = sshScopeKey(binding, SERVER_DESKTOP_FLAVOR);
      return probeSshHost(newSshRoute(request.alias, scopeKey, serverVersion), scopeKey, signal);
    }
    if (request.operation === "ssh-host-versions") {
      if (!sshControllerEnabled(options.config)) throw new Error("Desktop SSH is unavailable.");
      return {
        kind: "ssh-host-versions",
        desktopVersion: serverVersion,
        hosts: options.sshHosts?.versions() ?? [],
      };
    }
    if (request.operation === "restart-ssh-host") {
      if (!sshControllerEnabled(options.config) || !options.sshHosts)
        throw new Error("Desktop SSH is unavailable.");
      const trusted = await Effect.runPromise(options.hosts.get(binding, request.environmentId));
      if (!trusted || trusted.hostId !== request.hostId)
        throw new WsRpcError({ message: "This SSH host is not paired with this computer." });
      // The restart drops the current connection; the caller reconnects.
      options.connections.remove(request.hostId);
      await options.sshHosts.restart(
        {
          id: request.hostId,
          environmentId: request.environmentId,
          ownerUserId: binding.userId,
        },
        signal,
      );
      return { kind: "done" };
    }
    if (request.operation === "ssh-runtime-progress") {
      const progress = sshCopies.get(JSON.stringify([JSON.stringify(binding), request.alias]));
      return {
        kind: "ssh-runtime-progress",
        ...(progress?.phase ? { phase: progress.phase } : {}),
        doneBytes: progress?.doneBytes ?? 0,
        ...(progress?.totalBytes !== undefined ? { totalBytes: progress.totalBytes } : {}),
      };
    }
    if (request.operation === "copy-ssh-runtime") {
      if (!sshControllerEnabled(options.config)) throw new Error("Desktop SSH is unavailable.");
      const key = JSON.stringify([JSON.stringify(binding), request.alias]);
      if (sshCopies.has(key))
        throw new WsRpcError({ message: "The runtime is already being copied to this host." });
      const progress: SshCopyProgress = { doneBytes: 0 };
      sshCopies.set(key, progress);
      try {
        const scopeKey = sshScopeKey(binding, SERVER_DESKTOP_FLAVOR);
        await copySshRuntime({
          route: newSshRoute(request.alias, scopeKey, serverVersion),
          scopeKey,
          stateDir: options.config.stateDir,
          signal,
          onProgress: (phase, doneBytes, totalBytes) => {
            progress.phase = phase;
            progress.doneBytes = doneBytes;
            progress.totalBytes = totalBytes;
          },
        });
      } finally {
        sshCopies.delete(key);
      }
      return { kind: "ssh-runtime-ready" };
    }
    if (request.operation === "device-info" || request.operation === "redeem-code")
      assertRecoveryGeneration(generation);
    const bindingKey = JSON.stringify(binding);
    const expectedAccount = {
      accountUrl: account.accountUrl,
      userId: binding.userId,
      organizationId: binding.organizationId,
    };
    if (
      recovery &&
      (recovery.expiresAt <= Date.now() ||
        recovery.accountUrl !== account.accountUrl ||
        recovery.binding !== bindingKey)
    )
      recovery = undefined;
    if (
      recovering &&
      (request.operation === "device-info" ||
        request.operation === "redeem-code" ||
        request.operation === "confirm-code" ||
        request.operation === "add-ssh-host" ||
        request.operation === "pair")
    )
      throw new WsRpcError({ message: "Device registration recovery is in progress." });
    const client = createServerAccountClient(account.accountUrl);
    const hostProof = async () => {
      const identity = await readHostIdentity(options.config.hostIdentityPath);
      if (!identity || !account.hostId || account.hostKeyGeneration === undefined)
        throw new Error("Link this computer first");
      return mintHostProof({
        identity,
        apiIssuer: binding.accountAuthority,
        environmentId: local.environmentId,
        hostId: account.hostId,
        keyGeneration: account.hostKeyGeneration,
      });
    };
    for (const [id, preview] of previews) {
      if (Date.parse(preview.bundle.expiresAt) <= Date.now() || preview.binding !== bindingKey)
        previews.delete(id);
    }
    if (request.operation === "redeem-code") {
      if (previews.size >= 8) throw new Error("Finish or cancel the pending pairing first");
      const code = request.code
        .toUpperCase()
        .replace(/[^A-Z2-9]/g, "")
        .replace(/^(.{4})(.{4})$/, "$1-$2");
      const [{ SignJWT }, device] = await Promise.all([
        loadJose(),
        options.account.dialIdentity({ expectedAccount }),
      ]);
      const proof = await new SignJWT({ code })
        .setProtectedHeader({ alg: "ES256", typ: "synara-pairing-code+jwt" })
        .setIssuer("synara-device")
        .setSubject(binding.userId)
        .setAudience(binding.accountAuthority)
        .setIssuedAt()
        .setExpirationTime("60s")
        .setJti(randomUUID())
        .sign(device.key);
      const bundle = await withFreshAccessToken(
        {
          baseDir: accountStateDirectory(options.config.baseDir, options.config.devUrl),
          client,
          expectedIdentity: account,
        },
        (token) => {
          assertRecoveryGeneration(generation);
          return client.redeemRemotePairingCode(token, { code, deviceJkt: device.jkt, proof });
        },
      );
      if (
        bundle.accountAuthority !== binding.accountAuthority ||
        bundle.userId !== binding.userId ||
        bundle.organizationId !== binding.organizationId
      )
        throw new Error("Pairing belongs to another account");
      if (JSON.stringify((await readContext()).binding) !== bindingKey)
        throw new Error("Account changed during pairing");
      assertRecoveryGeneration(generation);
      previews.set(bundle.inviteId, { bundle, binding: bindingKey, deviceJkt: device.jkt });
      return {
        kind: "pairing-preview",
        inviteId: bundle.inviteId,
        environmentId: bundle.environmentId,
        label: bundle.label,
        rootFingerprint: bundle.rootFingerprint,
        expiresAt: bundle.expiresAt,
        deviceJkt: device.jkt,
      };
    }
    if (request.operation === "revoke-account-sessions") {
      return {
        kind: "account-sessions-revoked",
        ...(await options.account.revokeDeviceAccountSessions({ deviceId: request.deviceId })),
      };
    }
    if (request.operation === "device-info") {
      try {
        const identity = await options.account.dialIdentity({
          expectedAccount,
          revalidateRegistration: true,
        });
        assertRecoveryGeneration(generation);
        return { kind: "device-info", deviceJkt: identity.jkt, label: local.label };
      } catch (error) {
        if (!(error instanceof AccountDeviceKeyRevokedError)) throw error;
        const current = await readContext();
        assertRecoveryGeneration(generation);
        if (
          current.account.accountUrl !== account.accountUrl ||
          JSON.stringify(current.binding) !== bindingKey
        )
          throw new Error("Account changed during device registration");
        recovery = {
          id: randomUUID(),
          accountUrl: account.accountUrl,
          binding: bindingKey,
          revokedJkt: error.jkt,
          expiresAt: Date.now() + DEVICE_RECOVERY_TTL_MS,
        };
        return { kind: "device-registration-revoked", recoveryId: recovery.id };
      }
    }
    if (request.operation === "re-register-device") {
      if (recovery?.id !== request.recoveryId || recovering)
        throw new WsRpcError({
          code: "device_recovery_expired",
          message: "Device recovery expired. Select Find computer to check again.",
        });
      signal.throwIfAborted();
      const { revokedJkt } = recovery;
      recovery = undefined;
      recovering = true;
      recoveryGeneration++;
      try {
        previews.clear();
        const pending = [...pairing.values()];
        for (const pair of pending) pair.lifetime.abort(new Error("Device registration changed"));
        options.connections.closeAll(4403, "Controller device registration changed");
        await Promise.all(pending.map((pair) => pair.settled));
        signal.throwIfAborted();
        const registration = await options.account.recoverDeviceRegistration({
          expectedAccount,
          revokedJkt,
        });
        return { kind: "device-info", deviceJkt: registration.jkt, label: local.label };
      } finally {
        recovering = false;
      }
    }
    if (request.operation === "forget-host") {
      for (const [id, preview] of previews) {
        if (preview.bundle.environmentId === request.environmentId) previews.delete(id);
      }
      const pending = pairing.get(JSON.stringify([binding, request.environmentId]));
      pending?.lifetime.abort(new Error("Pairing cancelled"));
      // A cancelled setup must finish before deleting trust, or an in-flight
      // import/confirmation could recreate it after the user forgot the host.
      await pending?.settled;
      const trusted = await Effect.runPromise(options.hosts.get(binding, request.environmentId));
      if (trusted) options.connections.remove(trusted.hostId);
      await Effect.runPromise(options.hosts.forget(binding, request.environmentId));
      await forgetSshRoute(sshRouteFile(options.config.secretsDir, binding, request.environmentId));
      return { kind: "done" };
    }
    if (
      request.operation === "pair" ||
      request.operation === "confirm-code" ||
      request.operation === "add-ssh-host"
    ) {
      const preview =
        request.operation === "confirm-code" ? previews.get(request.inviteId) : undefined;
      let bundle = request.operation === "pair" ? request.bundle : preview?.bundle;
      let sshRoute: SshRoute | undefined;
      if (request.operation === "add-ssh-host") {
        if (
          !sshControllerEnabled(options.config) ||
          new URL(account.accountUrl).protocol !== "https:"
        )
          throw new WsRpcError({
            message:
              "SSH setup requires a local Synara desktop controller and an HTTPS account service.",
          });
        const key = JSON.stringify([bindingKey, request.alias]);
        if (sshSetups.has(key) || sshSetups.size >= 2)
          throw new WsRpcError({ message: "Finish the SSH setup already in progress." });
        const scopeKey = sshScopeKey(binding, SERVER_DESKTOP_FLAVOR);
        sshRoute = newSshRoute(request.alias, scopeKey, serverVersion);
        sshSetups.add(key);
        try {
          // Checking and copying the runtime can be cancelled: nothing is linked yet. The
          // dialog copies it first (copy-ssh-runtime), so this is normally a quick probe.
          await copySshRuntime({
            route: sshRoute,
            scopeKey,
            stateDir: options.config.stateDir,
            signal,
          });
          signal.throwIfAborted();
          // From enrollment on, a cancelled request must not stop halfway: the account
          // would hold a host link whose key the host never saved. Run to completion.
          bundle = await provisionSshHost({
            route: sshRoute,
            scopeKey,
            input: expectedAccount,
            signal: AbortSignal.timeout(3 * 60_000),
            challenge: async (environmentId) => {
              if (environmentId === local.environmentId)
                throw new WsRpcError({ message: "Select a different SSH host." });
              return withFreshAccessToken(
                {
                  baseDir: accountStateDirectory(options.config.baseDir, options.config.devUrl),
                  client,
                  expectedIdentity: account,
                },
                (token) =>
                  client.startHostLink(token, {
                    environmentId,
                    name: request.alias,
                    platform: "linux",
                    kind: "ssh-managed",
                  }),
              );
            },
          });
        } finally {
          sshSetups.delete(key);
        }
        assertRecoveryGeneration(generation);
        if (
          bundle.environmentId === local.environmentId ||
          bundle.accountAuthority !== binding.accountAuthority ||
          bundle.userId !== binding.userId ||
          bundle.organizationId !== binding.organizationId ||
          JSON.stringify((await readContext()).binding) !== bindingKey
        )
          throw new WsRpcError({
            message: "The SSH runtime belongs to a different account or environment.",
          });
      }
      if (
        !bundle ||
        (request.operation === "confirm-code" &&
          (preview?.binding !== bindingKey || request.rootFingerprint !== bundle.rootFingerprint))
      )
        throw new Error("Review a fresh pairing code and compare the host fingerprint");
      const key = JSON.stringify([binding, bundle.environmentId]);
      if (pairing.has(key)) throw new Error("Pairing is already in progress for this host");
      const lifetime = new AbortController();
      const pairSignal = AbortSignal.any([
        // An SSH host is already linked by now; finish pairing even if the caller leaves.
        ...(sshRoute ? [] : [signal]),
        lifetime.signal,
        ...(sshRoute ? [AbortSignal.timeout(45_000)] : []),
      ]);
      const settled = Promise.withResolvers<void>();
      const pending = { lifetime, settled: settled.promise };
      pairing.set(key, pending);
      try {
        pairSignal.throwIfAborted();
        const identity = await options.account.dialIdentity({ expectedAccount });
        pairSignal.throwIfAborted();
        if (preview && preview.deviceJkt !== identity.jkt) {
          previews.delete(bundle.inviteId);
          throw new Error("Review a fresh pairing code and compare the host fingerprint");
        }
        await Effect.runPromise(options.hosts.importInvitation(binding, bundle));
        pairSignal.throwIfAborted();
        const { hosts } = await options.account.listHosts();
        pairSignal.throwIfAborted();
        const host = hosts.find(
          (candidate) =>
            candidate.id === bundle.hostId && candidate.environmentId === bundle.environmentId,
        );
        if (!host) throw new Error("The invitation host is not available in this account");
        if (sshRoute && (host.kind !== "ssh-managed" || host.ownerUserId !== binding.userId))
          throw new WsRpcError({
            message: "The host is not an SSH runtime owned by this account.",
          });
        await pairRemoteHost({
          host,
          anchor: bundle,
          bundle,
          identity,
          label: local.label,
          signal: pairSignal,
          ...(sshRoute ? { sshRoute } : {}),
          requestGrant: async () => (await options.account.requestGrant({ hostId: host.id })).grant,
        });
        pairSignal.throwIfAborted();
        const current = await readContext();
        pairSignal.throwIfAborted();
        if (JSON.stringify(current.binding) !== JSON.stringify(binding))
          throw new Error("Account changed during pairing");
        const confirmed = await Effect.runPromise(
          options.hosts.confirm(
            binding,
            bundle.environmentId,
            bundle.rootFingerprint,
            new Date().toISOString(),
          ),
        );
        pairSignal.throwIfAborted();
        if (!confirmed) throw new Error("Local trust changed during pairing");
        if (sshRoute) {
          await writeSshRoute(
            sshRouteFile(options.config.secretsDir, binding, bundle.environmentId),
            sshRoute,
          );
          options.connections.remove(host.id);
        }
        // Keep the server-only bundle across transient failures. The public code
        // is still single-use; retries remain bound to this account and device.
        previews.delete(bundle.inviteId);
        return { kind: "paired", environmentId: bundle.environmentId, hostId: host.id };
      } finally {
        if (pairing.get(key) === pending) pairing.delete(key);
        settled.resolve();
      }
    }
    if (!account.hostId || account.hostOwnerUserId !== binding.userId)
      throw new Error("Link this host to your own account first");
    const identityPath = remoteTlsIdentityPath(options.config.secretsDir);
    if (request.operation === "reset-identity") {
      if (request.environmentId !== local.environmentId)
        throw new Error("The environment changed. Review the reset on this computer.");
      await Effect.runPromise(
        options.devices.resetEnvironment(local.environmentId, new Date().toISOString()),
      );
      await resetRemoteTlsIdentity(identityPath, local.environmentId);
      return { kind: "done" };
    }
    let identity;
    try {
      identity = await loadRemoteTlsIdentity(identityPath, local.environmentId);
    } catch (cause) {
      if (request.operation === "list")
        return {
          kind: "host-state",
          invitations: [],
          devices: [],
          rootExpiresAt: null,
          rootNeedsRepair: await Effect.runPromise(
            options.devices.hasIdentity(local.environmentId),
          ),
        };
      if ((cause as NodeJS.ErrnoException).code !== "ENOENT") throw cause;
      if (
        (request.operation !== "create-invitation" && request.operation !== "create-code") ||
        (await Effect.runPromise(options.devices.hasIdentity(local.environmentId)))
      ) {
        throw new Error(
          "The host root is missing. Restore it or explicitly reset remote trust before pairing again.",
        );
      }
      identity = await initializeRemoteTlsIdentity(identityPath, local.environmentId);
    }
    const anchor = remoteTlsAnchor(identity);
    const scope = {
      environmentId: EnvironmentId.makeUnsafe(local.environmentId),
      rootFingerprint: anchor.rootFingerprint,
      accountAuthority: binding.accountAuthority,
      userId: binding.userId,
      organizationId: binding.organizationId,
    };
    switch (request.operation) {
      case "create-code":
      case "create-invitation": {
        if (request.operation === "create-code") {
          // Renewal also invalidates already-redeemed pending invitations locally.
          for (const old of await Effect.runPromise(options.control.remotePairing.list(scope))) {
            if (!old.approved && !old.revoked)
              await Effect.runPromise(options.control.remotePairing.revoke(scope, old.inviteId));
          }
        }
        const invitation = await Effect.runPromise(options.control.remotePairing.create(scope));
        const flavor = desktopFlavorFromBundleId(process.env.SYNARA_DESKTOP_BUNDLE_ID);
        const channel: RemotePairingBundle["channel"] =
          flavor === "beta"
            ? "beta"
            : flavor === "canary"
              ? "canary"
              : flavor === "production"
                ? "stable"
                : "dev";
        const bundle: RemotePairingBundle = {
          v: 2,
          ...anchor,
          ...scope,
          ...invitation,
          channel,
          hostId: account.hostId,
          label: local.label,
        };
        if (request.operation === "create-code") {
          try {
            const code = await client.publishRemotePairingCode(
              await hostProof(),
              account.hostId,
              bundle,
            );
            return { kind: "pairing-code", ...code, rootFingerprint: bundle.rootFingerprint };
          } catch (error) {
            await Effect.runPromise(
              options.control.remotePairing.revoke(scope, invitation.inviteId),
            );
            throw error;
          }
        }
        return { kind: "invitation", bundle };
      }
      case "list":
        return {
          kind: "host-state",
          invitations: await Effect.runPromise(options.control.remotePairing.list(scope)),
          devices: await Effect.runPromise(options.devices.list(scope)),
          rootFingerprint: anchor.rootFingerprint,
          rootExpiresAt: new Date(
            new X509Certificate(identity.rootCertificate).validTo,
          ).toISOString(),
          rootNeedsRepair: remoteTlsRootNeedsRepair(identity),
          allowConnections: await Effect.runPromise(options.devices.allowsConnections(scope)),
        };
      case "approve":
        if (
          !(await Effect.runPromise(
            options.control.remotePairing.approve(scope, request.inviteId, request.deviceJkt),
          ))
        )
          throw new Error(
            "The invitation or requested device changed. Review it again on this host.",
          );
        return { kind: "done" };
      case "cancel-invitation":
        await Effect.runPromise(options.control.remotePairing.revoke(scope, request.inviteId));
        await client
          .cancelRemotePairingCode(await hostProof(), account.hostId, request.inviteId)
          .catch(() => {});
        return { kind: "done" };
      case "set-allow-connections":
        await Effect.runPromise(options.devices.setAllowConnections(scope, request.enabled));
        return { kind: "done" };
      case "revoke-device":
        await Effect.runPromise(
          options.devices.revoke(scope, request.deviceJkt, new Date().toISOString()),
        );
        return { kind: "done" };
    }
  };
}
