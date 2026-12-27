import http from "node:http";
import type { ListenOptions, Socket as TcpSocket } from "node:net";
import { duplexPair, type Duplex } from "node:stream";

import {
  MAX_WEBSOCKET_MESSAGE_BYTES,
  WS_FEATURE_PATH,
  WS_FEATURE_UNCOMPRESSED_QUERY,
} from "@synara/contracts";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import { Effect, Scope } from "effect";
import * as HttpServer from "effect/unstable/http/HttpServer";
import { ServeError } from "effect/unstable/http/HttpServerError";
import { HttpServerRequest } from "effect/unstable/http/HttpServerRequest";
import * as Socket from "effect/unstable/socket/Socket";
import { WebSocketServer, type WebSocket } from "ws";
import { confirmClientHello } from "./remoteTransport/tunnel";

export { MAX_WEBSOCKET_MESSAGE_BYTES };

const listeningServers = new Map<number, http.Server>();

/** A connection to this process's own server on `port` that skips the TCP stack, or undefined when it is not served here. */
export function connectInProcess(port: number): Duplex | undefined {
  const server = listeningServers.get(port);
  if (!server?.listening) return undefined;
  const [client, accepted] = duplexPair();
  // Destroying one side of a duplexPair does not close the other, unlike a socket.
  client.once("close", () => accepted.destroy());
  accepted.once("close", () => client.destroy());
  server.emit("connection", accepted);
  // Node's HTTP client calls setTimeout unguarded when a refused upgrade leaves the connection reusable.
  return Object.assign(client, { setTimeout: () => client });
}

const nativeUpgrades = new WeakMap<object, (accept: (socket: WebSocket) => void) => void>();

export function upgradeNativeWebSocket(
  source: object,
  release: (socket: WebSocket) => void = (socket) => socket.terminate(),
) {
  return Effect.acquireRelease(
    Effect.callback<WebSocket, Error>((resume) => {
      const upgrade = nativeUpgrades.get(source);
      nativeUpgrades.delete(source);
      if (!upgrade) {
        resume(
          Effect.fail(
            new Error("Native Node WebSocket upgrade is unavailable or already consumed"),
          ),
        );
        return;
      }
      try {
        upgrade((socket) => resume(Effect.succeed(socket)));
        // ws accepts synchronously and never calls back for a peer that already left; this wait is uninterruptible.
        resume(Effect.fail(new Error("Native WebSocket upgrade was refused")));
      } catch (cause) {
        resume(Effect.fail(new Error("Native WebSocket upgrade failed", { cause })));
      }
    }),
    (socket) => Effect.sync(() => release(socket)),
  );
}

/** Effect's own socket parks an upgrade, or a write, forever once the peer has left, which leaks the fiber and blocks shutdown. */
const upgradeEffectSocket = (source: object) =>
  Effect.suspend(() => {
    let connection: WebSocket | undefined;
    const acquire = upgradeNativeWebSocket(source, (socket) => socket.close()).pipe(
      Effect.map((socket) => {
        connection = socket;
        return socket as unknown as globalThis.WebSocket;
      }),
      Effect.mapError(
        () => new Socket.SocketError({ reason: new Socket.SocketCloseError({ code: 1006 }) }),
      ),
    );
    return Effect.map(Socket.fromWebSocket(acquire), (socket) =>
      Socket.Socket.of({
        ...socket,
        writer: Effect.map(
          socket.writer,
          (writeOnceOpen) => (chunk) =>
            Effect.suspend(() => {
              if (!connection) return writeOnceOpen(chunk);
              if (Socket.isCloseEvent(chunk)) connection.close(chunk.code, chunk.reason);
              else connection.send(chunk);
              return Effect.void;
            }),
        ),
      }),
    );
  });

function withEffectSocketUpgrade(request: HttpServerRequest): HttpServerRequest {
  const modify: HttpServerRequest["modify"] = (options) =>
    withEffectSocketUpgrade(request.modify(options));
  return Object.create(request, {
    upgrade: { value: upgradeEffectSocket(request.source) },
    modify: { value: modify },
  });
}

/** Node's parser owns the socket error listener until an upgrade; a peer reset before ws installs its own kills the backend. */
function handleClientSocketError(this: TcpSocket): void {
  this.destroy();
}

function protectClientSocket(socket: TcpSocket): void {
  socket.on("error", handleClientSocketError);
}

/** The pre-auth bootstrap socket never compresses: each compressed connection holds ~288 KiB of zlib state. */
const PER_MESSAGE_DEFLATE_OPTIONS = true;

const COMPRESSED_UPGRADE_PATH = WS_FEATURE_PATH;

/** Normalize like the router (case, duplicate slashes, percent-encoding, `;params`) so `/WS/BOOTSTRAP` cannot reach bootstrap as "compressed". */
function normalizeUpgradePath(requestUrl: string | undefined): string {
  const target = requestUrl ?? "";
  const afterAuthority = /^[a-z][a-z0-9+.-]*:\/\//i.test(target)
    ? target.replace(/^[a-z][a-z0-9+.-]*:\/\/[^/]*/i, "") || "/"
    : target;
  const pathOnly = afterAuthority.split("#")[0]?.split("?")[0] ?? "";
  let decoded = pathOnly;
  try {
    decoded = decodeURIComponent(pathOnly);
  } catch {}
  const withoutParams = decoded
    .split("/")
    .map((segment) => segment.split(";")[0] ?? "")
    .join("/");
  const collapsed = withoutParams.replace(/\/{2,}/g, "/").toLowerCase();
  return collapsed.length > 1 ? collapsed.replace(/\/+$/, "") : collapsed;
}

/** Fail closed: only the exact feature route negotiates compression, so no unauthenticated connection holds zlib state. */
export function upgradePathAllowsCompression(requestUrl: string | undefined): boolean {
  return normalizeUpgradePath(requestUrl) === COMPRESSED_UPGRADE_PATH;
}

export function upgradeOptsOutOfCompression(requestUrl: string | undefined): boolean {
  if (!requestUrl) return false;
  try {
    return (
      new URL(requestUrl, "http://upgrade.invalid").searchParams.get(
        WS_FEATURE_UNCOMPRESSED_QUERY.name,
      ) === WS_FEATURE_UNCOMPRESSED_QUERY.value
    );
  } catch {
    return false;
  }
}

/** Synara, not the platform adapter's 100 MiB default, controls admission before a message is decoded. */
export const makeBoundedNodeHttpServer = Effect.fnUntraced(function* (
  evaluate: () => http.Server,
  options: ListenOptions,
) {
  const scope = yield* Effect.scope;
  const server = evaluate();

  // Install before listen() so no accepted connection, even one reset during startup, lacks a permanent error handler.
  server.on("connection", protectClientSocket);

  yield* Scope.addFinalizer(
    scope,
    Effect.callback<void>((resume) => {
      server.off("connection", protectClientSocket);
      if (!server.listening) {
        resume(Effect.void);
        return;
      }
      server.close((error) => {
        if (error) resume(Effect.die(error));
        else resume(Effect.void);
      });
      // Its handlers are gone by now, so a client that reconnected meanwhile is never answered.
      server.closeAllConnections();
    }),
  );

  yield* Effect.callback<void, ServeError>((resume) => {
    const onError = (cause: Error) => resume(Effect.fail(new ServeError({ cause })));
    server.on("error", onError);
    server.listen(options, () => {
      server.off("error", onError);
      resume(Effect.void);
    });
  });

  const address = server.address()!;
  if (typeof address !== "string") {
    listeningServers.set(address.port, server);
    server.once("close", () => listeningServers.delete(address.port));
  }
  const makeBoundedWebSocketServer = (perMessageDeflate: boolean) =>
    Effect.acquireRelease(
      Effect.sync(
        () =>
          new WebSocketServer({
            noServer: true,
            maxPayload: MAX_WEBSOCKET_MESSAGE_BYTES,
            perMessageDeflate: perMessageDeflate ? PER_MESSAGE_DEFLATE_OPTIONS : false,
          }),
      ),
      (server) =>
        Effect.callback<void>((resume) => {
          for (const client of server.clients) client.terminate();
          server.close(() => resume(Effect.void));
        }),
    ).pipe(Scope.provide(scope));
  const featureWebSocketServer = yield* makeBoundedWebSocketServer(true);
  const uncompressedFeatureWebSocketServer = yield* makeBoundedWebSocketServer(false);
  const bootstrapWebSocketServer = yield* makeBoundedWebSocketServer(false);
  confirmClientHello(bootstrapWebSocketServer);

  return HttpServer.make({
    address:
      typeof address === "string"
        ? { _tag: "UnixAddress", path: address }
        : {
            _tag: "TcpAddress",
            hostname: address.address === "::" ? "0.0.0.0" : address.address,
            port: address.port,
          },
    serve: Effect.fnUntraced(function* (httpApp, middleware) {
      const serveScope = yield* Effect.scope;
      const handler = yield* NodeHttpServer.makeHandler(httpApp, {
        middleware: middleware as any,
        scope: serveScope,
      }) as Effect.Effect<
        (nodeRequest: http.IncomingMessage, nodeResponse: http.ServerResponse) => void
      >;
      const handleUpgrade = yield* NodeHttpServer.makeUpgradeHandler(
        Effect.succeed(bootstrapWebSocketServer),
        Effect.updateService(httpApp, HttpServerRequest, withEffectSocketUpgrade),
        {
          middleware: middleware as any,
          scope: serveScope,
        },
      );
      const upgradeHandler = (
        nodeRequest: http.IncomingMessage,
        socket: Parameters<typeof handleUpgrade>[1],
        head: Parameters<typeof handleUpgrade>[2],
      ) => {
        const webSocketServer = !upgradePathAllowsCompression(nodeRequest.url)
          ? bootstrapWebSocketServer
          : upgradeOptsOutOfCompression(nodeRequest.url)
            ? uncompressedFeatureWebSocketServer
            : featureWebSocketServer;
        nativeUpgrades.set(nodeRequest, (accept) => {
          webSocketServer.handleUpgrade(nodeRequest, socket, head, accept);
        });
        socket.once("close", () => nativeUpgrades.delete(nodeRequest));
        handleUpgrade(nodeRequest, socket, head);
      };

      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          server.off("request", handler);
          server.off("upgrade", upgradeHandler);
        }),
      );
      server.on("request", handler);
      server.on("upgrade", upgradeHandler);
    }),
  });
});
