import type { RemoteAccessManagement } from "./remotePairing/management";
import { requireRemoteConnections, requireHostSecretsSync } from "./remoteFeaturePolicy";
// FILE: wsHostsRpc.ts
// Purpose: The remote-host RPC handlers, as one owner-guarded unit.
// Layer: server RPC handlers
//
// Kept separate for the same enumerable owner boundary as wsAccountRpc.ts:
// every handler built here runs behind `requireOwnerRole`, and the tests
// iterate this module's keys. Hosts, registered devices, grants, and local
// enrollment are all machine account state; a paired client-role session must
// neither read nor mutate any of them. The guard runs before the handler
// effect is built, so a refused session touches no account or credential state.

import { WS_METHODS } from "@synara/contracts";
import { Effect } from "effect";

import {
  toAccountWsRpcError,
  toPairingVerificationWsRpcError,
  toSensitiveWsRpcError,
} from "./accountRpcErrors";
import type { HostsAccountSession } from "./accountSession";
import { requireOwnerRole } from "./wsOwnerOnly";
import type { RemoteSessionRegistry } from "./remoteSessions/sessionRegistry";
import type { HostConnectionsPort } from "./hostConnections/port";
import type { SshHostRuntime } from "./hostConnections/sshHostRuntime";

export interface HostsRpcHandlerDeps {
  readonly accountSession: HostsAccountSession;
  readonly remoteSessions: Pick<RemoteSessionRegistry, "list" | "end">;
  readonly hostConnections: HostConnectionsPort;
  readonly remoteAccess: RemoteAccessManagement;
  /** Desktop-managed SSH hosts join the account's host list (ADR 0017). */
  readonly sshHosts?: Pick<SshHostRuntime, "listHosts">;
}

const ownerHostsRpc = <A, E, R>(make: () => Effect.Effect<A, E, R>, fallbackMessage: string) =>
  requireOwnerRole.pipe(
    Effect.andThen(Effect.try({ try: () => requireRemoteConnections(), catch: (cause) => cause })),
    Effect.mapError((cause) => toAccountWsRpcError(cause, fallbackMessage)),
    Effect.flatMap(() =>
      make().pipe(Effect.mapError((cause) => toAccountWsRpcError(cause, fallbackMessage))),
    ),
  );

const ownerSensitiveHostsRpc = <A, E, R>(
  make: () => Effect.Effect<A, E, R>,
  fallbackMessage: string,
) =>
  requireOwnerRole.pipe(
    Effect.andThen(Effect.try({ try: () => requireRemoteConnections(), catch: (cause) => cause })),
    Effect.mapError((cause) => toAccountWsRpcError(cause, fallbackMessage)),
    Effect.flatMap(() =>
      make().pipe(Effect.mapError((cause) => toSensitiveWsRpcError(cause, fallbackMessage))),
    ),
  );

export function makeHostsRpcHandlers({
  accountSession,
  remoteSessions,
  hostConnections,
  remoteAccess,
  sshHosts,
}: HostsRpcHandlerDeps) {
  return {
    [WS_METHODS.hostsRemoteAccess]: (input: { request: Parameters<RemoteAccessManagement>[0] }) =>
      ownerSensitiveHostsRpc(
        () => Effect.tryPromise((signal) => remoteAccess(input.request, signal)),
        "Remote access operation failed",
      ),
    [WS_METHODS.hostsList]: () =>
      ownerHostsRpc(
        () =>
          Effect.tryPromise(async () => {
            const [account, ssh] = await Promise.all([
              accountSession.listHosts(),
              sshHosts?.listHosts().catch(() => []) ?? [],
            ]);
            return { ...account, hosts: [...account.hosts, ...ssh] };
          }),
        "Failed to list hosts",
      ),
    [WS_METHODS.hostsUpdate]: (input: Parameters<HostsAccountSession["updateHost"]>[0]) =>
      ownerHostsRpc(
        () => Effect.tryPromise(() => accountSession.updateHost(input)),
        "Failed to update the host",
      ),
    [WS_METHODS.hostsDelete]: (input: Parameters<HostsAccountSession["deleteHost"]>[0]) =>
      ownerHostsRpc(
        () => Effect.tryPromise(() => accountSession.deleteHost(input)),
        "Failed to delete the host",
      ),
    [WS_METHODS.hostsListDevices]: () =>
      ownerHostsRpc(
        () => Effect.tryPromise(() => accountSession.listDevices()),
        "Failed to list devices",
      ),
    [WS_METHODS.hostsRevokeDevice]: (input: Parameters<HostsAccountSession["revokeDevice"]>[0]) =>
      ownerHostsRpc(
        () => Effect.tryPromise(() => accountSession.revokeDevice(input)),
        "Failed to revoke the device",
      ),
    // The user code is a short-lived approval credential. Drop upstream
    // causes so neither a fetch error nor a serialized log can echo it.
    [WS_METHODS.hostsApproveDeviceLink]: (
      input: Parameters<HostsAccountSession["approveDeviceLink"]>[0],
    ) =>
      ownerSensitiveHostsRpc(
        () => Effect.tryPromise(() => accountSession.approveDeviceLink(input)),
        "Failed to approve the device link",
      ),
    [WS_METHODS.hostsRequestGrant]: (input: Parameters<HostsAccountSession["requestGrant"]>[0]) =>
      ownerHostsRpc(
        () => Effect.tryPromise(() => accountSession.requestGrant(input)),
        "Failed to request a host grant",
      ),
    [WS_METHODS.hostsEnrollment]: () =>
      ownerHostsRpc(
        () => Effect.tryPromise(() => accountSession.enrollment()),
        "Failed to read local host enrollment",
      ),
    [WS_METHODS.hostsUnlinkLocalHost]: () =>
      ownerHostsRpc(
        () => Effect.tryPromise(() => accountSession.unlinkLocalHost()),
        "Failed to unlink the local host",
      ),
    [WS_METHODS.hostsListSessions]: () =>
      ownerHostsRpc(
        () => Effect.sync(() => ({ sessions: remoteSessions.list() })),
        "Failed to list sessions",
      ),
    [WS_METHODS.hostsEndSession]: (input: { readonly sessionId: string }) =>
      ownerHostsRpc(
        () => Effect.sync(() => void remoteSessions.end(input.sessionId)),
        "Failed to end the session",
      ),
    [WS_METHODS.hostsBeginSyncKeyPairing]: () =>
      ownerHostsRpc(
        () => Effect.tryPromise(() => accountSession.beginSyncKeyPairing()),
        "Failed to start Sync-Key pairing",
      ),
    [WS_METHODS.hostsOfferSyncKey]: (input: Parameters<HostsAccountSession["offerSyncKey"]>[0]) =>
      ownerHostsRpc(
        () => Effect.tryPromise(() => accountSession.offerSyncKey(input)),
        "Failed to offer the Sync Key",
      ),
    [WS_METHODS.hostsReceiveSyncKey]: () =>
      ownerHostsRpc(
        () => Effect.tryPromise(() => accountSession.receiveSyncKey()),
        "Failed to receive the Sync Key",
      ),
    // Outbound sessions are a full-privilege bridge onto another machine, so
    // they are owner-only like every other hosts method. The grant is
    // short-lived and the error path may carry a relay close reason; neither
    // is sensitive, so the ordinary error mapping applies.
    [WS_METHODS.hostsConnect]: (input: { readonly hostId: string }) =>
      ownerHostsRpc(
        () => Effect.tryPromise(() => hostConnections.connect(input)),
        "Failed to connect to the host",
      ),
    [WS_METHODS.hostsDisconnect]: (input: { readonly hostId: string }) =>
      ownerHostsRpc(
        () => Effect.tryPromise(() => hostConnections.disconnect(input)),
        "Failed to disconnect from the host",
      ),
    [WS_METHODS.hostsListConnections]: () =>
      ownerHostsRpc(
        () => Effect.tryPromise(() => hostConnections.list()),
        "Failed to list host connections",
      ),
    [WS_METHODS.hostsConfirmSyncKey]: (
      input: Parameters<HostsAccountSession["confirmSyncKey"]>[0],
    ) =>
      requireOwnerRole.pipe(
        Effect.flatMap(() =>
          Effect.try({ try: () => requireHostSecretsSync(), catch: (cause) => cause })
            .pipe(Effect.andThen(Effect.tryPromise(() => accountSession.confirmSyncKey(input))))
            .pipe(
              Effect.mapError((cause) =>
                toPairingVerificationWsRpcError(cause, "Failed to confirm Sync-Key pairing"),
              ),
            ),
        ),
      ),
  };
}
