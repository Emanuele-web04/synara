import { mkdir, writeFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { installCloudflared, CLOUDFLARED_VERSION } from "@synara/shared/cloudflared";
import { startCloudflareIngress } from "./cloudflare/ingress";
import { startCloudflareConnector } from "./cloudflare/connector";
import {
  authorizationFailureCode,
  requestAuthorizationSnapshot,
  startRemoteAuthorization,
} from "./cloudflare/authorization";
import { reportReliabilityIssue } from "./reliability";
import { makeRetryableTeardown } from "./retryableTeardown";
import { recordRemoteBillingPolicyHint } from "./remoteBillingPolicy";
import { registerHostAuthorizationNudge } from "./hostConnectivitySignals";
import { accountStateDirectory } from "./accountAuth";
import { createRemoteResourceGateway } from "./remoteTransport/resourceGateway";
import { requireRemoteConnections } from "./remoteFeaturePolicy";
import http from "node:http";
import { Effect } from "effect";
import type { AuthControlPlaneShape } from "./auth/Services/AuthControlPlane";
import type { RemoteDeviceTrustRepositoryShape } from "./persistence/Services/RemoteDeviceTrust";
import { acceptRemotePairing } from "./remotePairing/gateway";

import { AccountApiError } from "@synara/shared/account";
import { createServerAccountClient } from "./accountHttp";
import { WebSocketServer } from "ws";
import {
  loadRemoteTlsIdentity,
  remoteTlsIdentityPath,
  remoteTlsAnchor,
} from "./remoteTransport/certificates";
import {
  confirmClientHello,
  RemoteTlsServer,
  REMOTE_INNER_RPC_PATH,
  REMOTE_INNER_PAIRING_PATH,
} from "./remoteTransport/tunnel";

import { EnvironmentId, HOST_SESSION_CLOSE_REVOKED, type TunnelStatus } from "@synara/contracts";
import {
  accountApiIssuer,
  readAccountFile,
  refreshHostRegistration,
  recordRemoteBillingPolicy,
  resolveEnvironmentId,
} from "./accountAuth";
import type { SessionCredentialServiceShape } from "./auth/Services/SessionCredentialService";
import type { ServerConfigShape } from "./config";
import { startEndpointReporter } from "./endpointReporter";
import {
  ApiJwksCache,
  HostAuthorizationUnavailableError,
  HostGrantVerifier,
  HostMintService,
} from "./hostAuth";
import { mintHostProof, readHostIdentity } from "./hostIdentity";
import { MAX_WEBSOCKET_MESSAGE_BYTES } from "./nodeHttpServer";
import {
  bridgeRemoteSocketToLocalRpc,
  RemoteConnectionGateway,
  RemoteSessionRegistry,
  registerHostRemoteSocketAcceptor,
} from "./remoteSessions";

export interface HostConnectivityOptions {
  readonly config: ServerConfigShape;
  readonly connectorExecutable?: () => Promise<string>;
  readonly listeningPort: number;
  readonly localSessions: SessionCredentialServiceShape;
  readonly remoteSessions: RemoteSessionRegistry;
  readonly remoteTrust: RemoteDeviceTrustRepositoryShape;
  readonly authControlPlane: AuthControlPlaneShape;
}

export function createTunnelHeartbeat(checkSoon: () => void) {
  let generation: string | undefined;
  let ready = false;
  let snapshot: { generation: string; status: TunnelStatus } | undefined;
  let timer: NodeJS.Timeout | undefined;

  const update = (value: boolean, currentGeneration: string | undefined) => {
    if (value === ready && generation === currentGeneration) return;
    if (generation !== currentGeneration) snapshot = undefined;
    generation = currentGeneration;
    ready = value;
    clearTimeout(timer);
    const status = ready ? "online" : "offline";
    if (!currentGeneration || snapshot?.status === status) return;
    timer = setTimeout(
      () => {
        snapshot = { generation: currentGeneration, status };
        checkSoon();
      },
      ready ? 1_000 : 6_000,
    );
    timer.unref();
  };
  return {
    read: () => snapshot,
    provision: (next: string | undefined) => update(false, next),
    ready: (value: boolean) => update(value, generation),
    stop: () => clearTimeout(timer),
  };
}

export async function startHostConnectivity(
  options: HostConnectivityOptions,
): Promise<() => Promise<void>> {
  requireRemoteConnections(options.config.stateDir);
  const credentials = await readAccountFile(
    accountStateDirectory(options.config.baseDir, options.config.devUrl),
  );
  if (
    !credentials?.hostId ||
    !credentials.hostOwnerUserId ||
    !credentials.organizationId ||
    credentials.hostKeyGeneration === undefined ||
    (credentials.userId !== undefined && credentials.userId !== credentials.hostOwnerUserId)
  ) {
    return async () => {};
  }
  const identity = await readHostIdentity(options.config.hostIdentityPath);
  if (!identity) return async () => {};
  const environmentId = await resolveEnvironmentId(options.config.baseDir, options.config.devUrl);
  const client = createServerAccountClient(credentials.accountUrl);
  const hostProof = () =>
    mintHostProof({
      identity,
      apiIssuer: accountApiIssuer(credentials.accountUrl),
      environmentId,
      hostId: credentials.hostId!,
      keyGeneration: credentials.hostKeyGeneration!,
    });
  const rememberBillingPolicy = async (enforced: boolean, requestedAt: number) => {
    const saved = await recordRemoteBillingPolicy(
      accountStateDirectory(options.config.baseDir, options.config.devUrl),
      {
        accountUrl: credentials.accountUrl,
        hostId: credentials.hostId!,
        ownerUserId: credentials.hostOwnerUserId!,
      },
      enforced,
    );
    if (!saved) throw new Error("The linked host changed during remote authorization");
    if (enforced) {
      options.remoteSessions.setRemoteBillingEnforced(true);
      if (!options.remoteSessions.canAdmitRemoteSession())
        options.remoteSessions.closeAll("Remote billing policy requires authorization");
    }
    await recordRemoteBillingPolicyHint(
      accountStateDirectory(options.config.baseDir, options.config.devUrl),
      credentials.accountUrl,
      enforced,
      undefined,
      requestedAt,
    );
    if (!enforced) options.remoteSessions.setRemoteBillingEnforced(false);
  };
  let heartbeat: ReturnType<typeof createTunnelHeartbeat> | undefined;
  const readAuthorization = async (signal?: AbortSignal) => {
    let requestedAt = performance.now();
    const request = (attemptSignal?: AbortSignal) => {
      requestedAt = performance.now();
      return hostProof().then((proof) =>
        client.getHostAuthorization(proof, credentials.hostId!, attemptSignal, heartbeat?.read()),
      );
    };
    try {
      const authorization = await (signal
        ? requestAuthorizationSnapshot(request, { signal })
        : request());
      if (typeof authorization.remoteBillingEnforced === "boolean")
        await rememberBillingPolicy(authorization.remoteBillingEnforced, requestedAt);
      else {
        // Never the admission gate here: this runs inside the authorization check it waits on.
        await options.remoteSessions.prepareBillingPolicy();
        if (options.remoteSessions.remoteBillingEnforced)
          throw new Error("The account service did not confirm the commercial policy");
      }
      return authorization;
    } catch (error) {
      if (!signal?.aborted) reportReliabilityIssue(authorizationFailureCode(error));
      if (
        error instanceof AccountApiError &&
        ((error.status === 403 && error.code === "subscription_required") ||
          (error.status === 503 && error.code === "billing_unavailable"))
      )
        await rememberBillingPolicy(true, requestedAt);
      throw error;
    }
  };
  try {
    await readAuthorization();
  } catch (error) {
    if (options.remoteSessions.remoteBillingEnforced)
      options.remoteSessions.closeAll("Remote authorization unavailable");
    throw error;
  }
  const tlsIdentity = await loadRemoteTlsIdentity(
    remoteTlsIdentityPath(options.config.secretsDir),
    environmentId,
  );
  const trustScope = {
    environmentId: EnvironmentId.makeUnsafe(environmentId),
    rootFingerprint: remoteTlsAnchor(tlsIdentity).rootFingerprint,
    accountAuthority: accountApiIssuer(credentials.accountUrl),
    userId: credentials.hostOwnerUserId,
    organizationId: credentials.organizationId,
  };
  let admissionAvailable = () => false;
  let ensureAdmission: () => Promise<void> = async () => {};
  let lastAdmitted = false;
  const admitNow = async () => {
    await ensureAdmission();
    lastAdmitted = admissionAvailable();
    return lastAdmitted;
  };
  const authorizeDevice = async (userId: string, deviceJkt: string, generation?: number) => {
    if (!(await admitNow())) throw new HostAuthorizationUnavailableError();
    if (userId !== trustScope.userId)
      throw new Error("Only the locally linked owner is authorized");
    const trusted = await Effect.runPromise(
      options.remoteTrust.authorize(trustScope, deviceJkt, generation),
    );
    if (!trusted) throw new Error("Device approval is missing or revoked on this host");
    return trusted.generation;
  };
  const refreshAuthorization = async () => {
    const authorization = await readAuthorization(controller.signal);
    for (const jkt of authorization.revokedDeviceJkts) {
      options.remoteSessions.closeDevice(jkt);
      await Effect.runPromise(
        options.remoteTrust.revoke(trustScope, jkt, new Date().toISOString()),
      );
      options.remoteSessions.closeDevice(jkt);
    }
    const pending = authorization.pendingRevocationDeviceJkts ?? [];
    if (pending.length) {
      await client
        .acknowledgeDeviceRevocations(
          await hostProof(),
          credentials.hostId!,
          pending,
          controller.signal,
        )
        .catch(() => {});
    }
    return authorization;
  };
  const remoteSessions = options.remoteSessions;
  const apiJwks = new ApiJwksCache(() => client.getApiJwks());
  const grantOptions = {
    apiIssuer: accountApiIssuer(credentials.accountUrl),
    environmentId,
    hostId: credentials.hostId,
    ownerUserId: credentials.hostOwnerUserId,
    getApiJwks: () => apiJwks.get(),
    refreshApiJwksForUnknownKid: () => apiJwks.refreshForUnknownKid(),
  };
  const grants = new HostGrantVerifier(grantOptions);
  const mintService = new HostMintService({
    ...grantOptions,
    grants,
    identity,
    keyGeneration: credentials.hostKeyGeneration,
    authorizeDevice,
  });
  const gateway = new RemoteConnectionGateway({
    mintService,
    identity,
    environmentId,
    keyGeneration: credentials.hostKeyGeneration,
    sessions: remoteSessions,
    authorizeDevice: async (userId, deviceJkt, generation) => {
      await authorizeDevice(userId, deviceJkt, generation);
    },
    bridgeToLocal: async (socket, peer, earlyRpc) => {
      await bridgeRemoteSocketToLocalRpc(
        socket,
        peer,
        {
          listeningPort: options.listeningPort,
          sessions: options.localSessions,
          attachmentScope: {
            ...trustScope,
            deviceJkt: peer.deviceJkt,
            trustGeneration: peer.trustGeneration,
          },
        },
        earlyRpc,
      );
      void Effect.runPromise(
        options.remoteTrust.markConnected(trustScope, peer.deviceJkt, new Date().toISOString()),
      ).catch(() => {});
    },
  });
  const controller = new AbortController();
  const stops: Array<() => void | Promise<void>> = [];
  let paidAdmissionAvailable = () => false;
  stops.push(
    remoteSessions.registerAdmissionGuard({
      authority: accountApiIssuer(credentials.accountUrl),
      available: () => paidAdmissionAvailable(),
      prepare: () => ensureAdmission(),
    }),
  );
  let finishSetup!: () => void;
  const setupDone = new Promise<void>((resolve) => {
    finishSetup = resolve;
  });
  let activeTunnelId: string | undefined;
  // A revocation can arrive while a listener is still binding; own all resources from that setup before declaring teardown complete.
  const runTeardown = makeRetryableTeardown(stops, setupDone);
  const stop = () => {
    controller.abort();
    remoteSessions.closeAll();
    return runTeardown();
  };
  try {
    const tunnel = new RemoteTlsServer({
      identity: tlsIdentity,
      admit: () => admitNow(),
      onOuterAccept: () => {
        void ensureAdmission().catch(() => {});
      },
      upgradeHeaders: (path) =>
        path === REMOTE_INNER_RPC_PATH ? ["X-Synara-Remote-Auth: v2-single-rtt, early-rpc"] : [],
      request: createRemoteResourceGateway({
        identity,
        environmentId,
        keyGeneration: credentials.hostKeyGeneration,
        rootFingerprint: trustScope.rootFingerprint,
        listeningPort: options.listeningPort,
        localSessions: options.localSessions,
        sessions: remoteSessions,
        authorizeDevice: async (userId, jkt, generation) => {
          await authorizeDevice(userId, jkt, generation);
        },
      }),
      accept: (socket, path, ingress) => {
        if (!admissionAvailable()) {
          reportReliabilityIssue("remote.admission_refused");
          socket.close(1012, "Remote authorization unavailable");
          return;
        }
        if (path === REMOTE_INNER_PAIRING_PATH) {
          acceptRemotePairing(
            socket,
            trustScope,
            options.authControlPlane.remotePairing,
            options.remoteTrust,
            grants,
          );
          return;
        }
        if (path !== REMOTE_INNER_RPC_PATH) {
          socket.close(1008, "Pairing unavailable");
          return;
        }
        return gateway.accept(socket, ingress.via);
      },
    });
    stops.push(() => tunnel.close());
    stops.push(
      options.remoteTrust.onRevoked((scope, jkt) => {
        if (
          scope.environmentId !== environmentId ||
          scope.rootFingerprint !== trustScope.rootFingerprint
        )
          return;
        if (jkt) remoteSessions.closeDevice(jkt);
        else {
          remoteSessions.closeAll("remote access disabled", HOST_SESSION_CLOSE_REVOKED);
          tunnel.close();
          const disabling = hostProof()
            .then((proof) => client.disableRemoteTunnel(proof, credentials.hostId!, activeTunnelId))
            .catch(() => {});
          // Serialize retirement with a replacement root/host instance; a known allocation's ID also fences a delayed disable response.
          stops.push(() => disabling);
          void stop().catch(() =>
            console.warn("[synara] Remote connector cleanup could not be verified."),
          );
        }
      }),
    );
    const renewal = setInterval(() => {
      void loadRemoteTlsIdentity(remoteTlsIdentityPath(options.config.secretsDir), environmentId)
        .then((renewed) => {
          if (!controller.signal.aborted) tunnel.renew(renewed);
        })
        .catch(() => {
          console.warn("[synara] Remote TLS identity unavailable; local re-pair is required.");
          void stop().catch(() =>
            console.warn("[synara] Remote connector cleanup could not be verified."),
          );
        });
    }, 60 * 60_000);
    renewal.unref();
    stops.push(() => clearInterval(renewal));
    stops.push(
      registerHostRemoteSocketAcceptor((socket, headers) =>
        tunnel.accept(socket, { via: "direct" }, headers),
      ),
    );
    const expirySweep = setInterval(() => remoteSessions.dropExpired(), 30_000);
    expirySweep.unref();
    stops.push(() => clearInterval(expirySweep));

    stops.push(
      startEndpointReporter({
        report: () =>
          refreshHostRegistration({
            baseDir: options.config.baseDir,
            ...(options.config.devUrl ? { devUrl: options.config.devUrl } : {}),
            client,
          }),
      }),
    );

    const authorizationPoll = startRemoteAuthorization({
      signal: controller.signal,
      refresh: refreshAuthorization,
      apply: async (snapshot) => {
        await remoteSessions.reverify(snapshot);
      },
      unavailable: async (permanent) => {
        remoteSessions.closeAll(
          "Remote authorization unavailable",
          permanent ? HOST_SESSION_CLOSE_REVOKED : 1012,
        );
        if (permanent)
          await Effect.runPromise(
            options.remoteTrust.disable(trustScope, new Date().toISOString()),
          );
      },
      active: () => remoteSessions.remoteConnectionsOpen,
      log: (message) => console.warn(`[synara] ${message}`),
    });
    paidAdmissionAvailable = authorizationPoll.paidAvailable;
    ensureAdmission = authorizationPoll.ensureFresh;
    stops.push(remoteSessions.onRemoteConnectionOpened(authorizationPoll.wake));
    stops.push(registerHostAuthorizationNudge(authorizationPoll.checkSoon));
    admissionAvailable = () =>
      authorizationPoll.available() &&
      (!remoteSessions.remoteBillingEnforced || remoteSessions.canAdmitRemoteSession());
    // The loop handles its own failure. Teardown only waits for it to end, and retrying could not change a settled outcome.
    stops.push(() => authorizationPoll.done.catch(() => {}));
    heartbeat = createTunnelHeartbeat(authorizationPoll.checkSoon);
    controller.signal.addEventListener("abort", heartbeat.stop, { once: true });
    let connectorReady = false;
    const ingress = await startCloudflareIngress(
      tunnel,
      () => admissionAvailable() && connectorReady,
      () => ensureAdmission(),
      () => connectorReady && lastAdmitted && authorizationPoll.lastCheckAdmitted(),
    );
    stops.push(ingress.close);
    const connectorHome = join(options.config.baseDir, "tools", "cloudflared", "home");
    await mkdir(connectorHome, { recursive: true, mode: 0o700 });
    const connectorConfig = join(connectorHome, "managed.yml");
    await writeFile(connectorConfig, "{}\n", { mode: 0o600 });
    let executable: Promise<string> | undefined;
    const connector = startCloudflareConnector({
      home: connectorHome,
      configurationFile: connectorConfig,
      signal: controller.signal,
      executable:
        options.connectorExecutable ??
        ((signal) =>
          (executable ??= process.env.SYNARA_CLOUDFLARED_PATH
            ? isAbsolute(process.env.SYNARA_CLOUDFLARED_PATH)
              ? Promise.resolve(process.env.SYNARA_CLOUDFLARED_PATH)
              : Promise.reject(new Error("The connector override must be an absolute path"))
            : installCloudflared(
                join(options.config.baseDir, "tools", "cloudflared", CLOUDFLARED_VERSION),
                process.platform,
                process.arch,
                signal,
              ).catch((error) => {
                executable = undefined;
                throw error;
              }))),
      token: async (signal) => {
        if (!(await admitNow())) throw new Error("Remote authorization unavailable");
        const config = await hostProof()
          .then((proof) =>
            client.provisionRemoteTunnel(proof, credentials.hostId!, ingress.port, signal),
          )
          .catch((error: unknown) => {
            if (!signal.aborted) reportReliabilityIssue("remote.tunnel_provision_failed");
            throw error;
          });
        if (controller.signal.aborted) throw new Error("Remote connector stopped");
        activeTunnelId = config.tunnelId;
        heartbeat?.provision(config.connectorGeneration);
        ingress.setHostname(config.hostname);
        return config.connectorToken;
      },
      active: () => remoteSessions.remoteConnectionsOpen || tunnel.connectionCount > 0,
      ready: (ready) => {
        connectorReady = ready;
        if (!controller.signal.aborted) heartbeat?.ready(ready);
      },
    });
    stops.push(connector.stop);

    if (options.config.sshForwardPort !== undefined) {
      const server = http.createServer((_request, response) => {
        response.writeHead(426).end("WebSocket upgrade required");
      });
      const websocket = new WebSocketServer({
        server,
        maxPayload: MAX_WEBSOCKET_MESSAGE_BYTES,
        perMessageDeflate: false,
      });
      confirmClientHello(websocket);
      websocket.on("connection", (socket, request) =>
        tunnel.accept(socket, { via: "ssh-forward" }, request.headers),
      );
      stops.push(() => {
        for (const socket of websocket.clients) socket.terminate();
        websocket.close();
        server.close();
      });
      await new Promise<void>((resolve, reject) => {
        const onError = (error: Error) => reject(error);
        server.once("error", onError);
        server.listen(options.config.sshForwardPort, "127.0.0.1", () => {
          server.off("error", onError);
          resolve();
        });
      });
    }
    return stop;
  } catch (error) {
    finishSetup();
    await stop();
    throw error;
  } finally {
    finishSetup();
  }
}
