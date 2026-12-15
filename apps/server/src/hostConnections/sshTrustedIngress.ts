// FILE: sshTrustedIngress.ts
// Purpose: On a desktop-managed SSH host, accept the desktop's sessions on the loopback SSH
//          forward port. Each socket must present the SSH capability (0600 file, read per
//          connection so rotation applies at once) and is bridged exactly like a Remote v2
//          client: role client, remote origin, a remote-device principal (ADR 0017).
// Layer: Desktop-managed SSH hosts (host side)
// Exports: startSshTrustedIngress

import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import http from "node:http";
import type { Duplex } from "node:stream";

import {
  type AuthSessionId,
  HOST_SESSION_CLOSE_AUTH_FAILED,
  HOST_SESSION_CLOSE_PROTOCOL_ERROR,
  WsBootstrapNegotiateInput,
} from "@synara/contracts";
import {
  decodeRemoteResourceReference,
  remoteResourceRoute,
  REMOTE_RESOURCE_PATH,
} from "@synara/shared/remoteResources";
import { Duration, Effect, Schema } from "effect";
import { type RawData, WebSocketServer } from "ws";

import type { SessionCredentialServiceShape } from "../auth/Services/SessionCredentialService";
import { bindRemoteAttachmentSession } from "../managedAttachmentPrincipal";
import { MAX_WEBSOCKET_MESSAGE_BYTES } from "../nodeHttpServer";
import { bridgeRemoteSocketToLocalRpc, type RemoteSessionRegistry } from "../remoteSessions";
import { proxyResourceRequest, resourceRequestHeaders } from "../remoteTransport/resourceProxy";
import { negotiateWsCompatibility } from "../wsCompatibility";
import {
  readSshCapabilityHeader,
  sshCapabilityDigest,
  sshCapabilityMatches,
  SSH_TRUSTED_RPC_PATH,
  SSH_TRUSTED_SESSION_SECONDS,
  SSH_TRUSTED_WS_PER_MESSAGE_DEFLATE,
} from "./sshTrustedProtocol";

const SSH_USER = "ssh";
const HANDSHAKE_TIMEOUT_MS = 15_000;

export interface SshTrustedIngressOptions {
  readonly port: number;
  readonly capabilityFile: string;
  readonly environmentId: string;
  /** The host's own server port; bridged sessions use its ordinary local admission. */
  readonly listeningPort: number;
  readonly localSessions: SessionCredentialServiceShape;
  readonly remoteSessions: RemoteSessionRegistry;
}

export async function startSshTrustedIngress(
  options: SshTrustedIngressOptions,
): Promise<() => Promise<void>> {
  // Alto for SSH hosts is enforced by the controlling desktop (ADR 0017).
  const releaseAdmission = options.remoteSessions.registerControllerAttestedAdmission();
  const capability = async () =>
    (await readFile(options.capabilityFile, "utf8").catch(() => "")).trim();
  const authorize = async (header: string | undefined) => {
    const expected = await capability();
    const presented = readSshCapabilityHeader(header);
    return presented && sshCapabilityMatches(presented, expected) ? expected : undefined;
  };
  const attachmentScope = (current: string) => ({
    environmentId: options.environmentId,
    rootFingerprint: "ssh-capability",
    userId: SSH_USER,
    deviceJkt: sshCapabilityDigest(current),
    trustGeneration: 1,
  });

  const server = http.createServer((request, response) => {
    const path = new URL(request.url ?? "/", "http://ssh.invalid").pathname;
    if (request.method === "GET" && path === "/health") {
      response.writeHead(200).end();
      return;
    }
    if (path !== REMOTE_RESOURCE_PATH) {
      response.writeHead(404).end();
      return;
    }
    void serveResource(request, response);
  });

  const serveResource = async (request: http.IncomingMessage, response: http.ServerResponse) => {
    let sessionId: AuthSessionId | undefined;
    let unbind: (() => void) | undefined;
    let closed = false;
    const cleanup = () => {
      closed = true;
      unbind?.();
      unbind = undefined;
      if (sessionId !== undefined) {
        void Effect.runPromise(options.localSessions.revoke(sessionId)).catch(() => {});
        sessionId = undefined;
      }
    };
    response.once("close", cleanup);
    try {
      const current = await authorize(request.headers.authorization);
      if (!current) throw new Error("Missing SSH capability");
      const url = new URL(request.url ?? "", "http://ssh.invalid");
      const encoded = url.searchParams.get("reference");
      if (!encoded || [...url.searchParams.keys()].some((key) => key !== "reference"))
        throw new Error("Invalid resource endpoint");
      const reference = decodeRemoteResourceReference(encoded);
      if (reference.environmentId !== options.environmentId)
        throw new Error("Wrong resource environment");
      const route = remoteResourceRoute(reference.resource);
      if (request.method !== route.method) throw new Error("Wrong resource method");
      const headers = resourceRequestHeaders(request.headers, route.maxBodyBytes);
      if (closed) return;
      const issued = await Effect.runPromise(
        options.localSessions.issue({
          ttl: Duration.minutes(10),
          subject: SSH_USER,
          role: "client",
          accessOrigin: "remote",
          method: "bearer-session-token",
          client: { label: "Synara SSH desktop resource", deviceType: "unknown" },
        }),
      );
      sessionId = issued.sessionId;
      if (closed) {
        cleanup();
        return;
      }
      unbind = bindRemoteAttachmentSession(issued.sessionId, attachmentScope(current));
      proxyResourceRequest({
        request,
        response,
        maxBodyBytes: route.maxBodyBytes,
        target: {
          hostname: "127.0.0.1",
          port: options.listeningPort,
          path: route.path,
          method: route.method,
          headers: {
            ...headers,
            authorization: `Bearer ${issued.token}`,
            origin: `http://127.0.0.1:${options.listeningPort}`,
          },
        },
        onDone: cleanup,
      });
    } catch {
      cleanup();
      if (!response.headersSent && !response.destroyed)
        response.writeHead(403, { "Cache-Control": "no-store" }).end("SSH resource refused");
      else response.destroy();
    }
  };

  const websocket = new WebSocketServer({
    noServer: true,
    maxPayload: MAX_WEBSOCKET_MESSAGE_BYTES,
    perMessageDeflate: SSH_TRUSTED_WS_PER_MESSAGE_DEFLATE,
  });
  server.on("upgrade", (request: http.IncomingMessage, socket: Duplex, head: Buffer) => {
    void (async () => {
      const path = new URL(request.url ?? "/", "http://ssh.invalid").pathname;
      const current =
        path === SSH_TRUSTED_RPC_PATH ? await authorize(request.headers.authorization) : undefined;
      if (!current) {
        socket.end("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
        return;
      }
      websocket.handleUpgrade(request, socket, head, (client) => accept(client, current));
    })().catch(() => socket.destroy());
  });

  const accept = (socket: import("ws").WebSocket, current: string) => {
    socket.on("error", () => socket.terminate());
    let removeSession: (() => void) | undefined;
    const fail = (code: number, reason: string) => {
      removeSession?.();
      removeSession = undefined;
      socket.close(code, reason);
    };
    const timer = setTimeout(
      () => fail(HOST_SESSION_CLOSE_PROTOCOL_ERROR, "SSH handshake timed out"),
      HANDSHAKE_TIMEOUT_MS,
    );
    socket.once("close", () => {
      clearTimeout(timer);
      removeSession?.();
    });
    socket.once("message", (raw: RawData) => {
      void (async () => {
        const frame = JSON.parse(raw.toString()) as Record<string, unknown>;
        if (frame.v !== 1 || frame.type !== "session_authorize")
          throw new Error("expected session_authorize frame");
        const client = Schema.decodeUnknownSync(WsBootstrapNegotiateInput)(frame.client);
        const negotiated = await Effect.runPromise(
          negotiateWsCompatibility(client).pipe(
            Effect.match({
              onFailure: (error) => ({ error }),
              onSuccess: (compatibility) => ({ compatibility }),
            }),
          ),
        );
        if ("error" in negotiated) {
          socket.send(
            JSON.stringify({ v: 2, type: "session_incompatible", error: negotiated.error }),
          );
          fail(1008, "Incompatible renderer protocol");
          return;
        }
        const expiresAtSeconds = Math.floor(Date.now() / 1000) + SSH_TRUSTED_SESSION_SECONDS + 60;
        removeSession = options.remoteSessions.add({
          id: randomUUID(),
          userId: SSH_USER,
          deviceJkt: sshCapabilityDigest(current),
          startedAt: new Date().toISOString(),
          expiresAtSeconds,
          via: "ssh-forward",
          close: (code, reason) => socket.close(code, reason),
        });
        await bridgeRemoteSocketToLocalRpc(
          socket,
          {
            userId: SSH_USER,
            expiresAtSeconds,
            client,
            compatibility: negotiated.compatibility,
          },
          {
            listeningPort: options.listeningPort,
            sessions: options.localSessions,
            attachmentScope: attachmentScope(current),
          },
        );
        clearTimeout(timer);
        socket.send(
          JSON.stringify({
            v: 2,
            type: "session_ready",
            compatibility: negotiated.compatibility,
            environmentId: options.environmentId,
          }),
        );
      })().catch((error: unknown) =>
        fail(
          error instanceof SyntaxError
            ? HOST_SESSION_CLOSE_PROTOCOL_ERROR
            : HOST_SESSION_CLOSE_AUTH_FAILED,
          "SSH session setup failed",
        ),
      );
    });
  };

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(options.port, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });
  return async () => {
    releaseAdmission();
    for (const socket of websocket.clients) socket.terminate();
    websocket.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  };
}
