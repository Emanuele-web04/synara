import http from "node:http";
import type { ListenOptions, Socket } from "node:net";

import {
  MAX_WEBSOCKET_MESSAGE_BYTES,
  WS_FEATURE_PATH,
  WS_FEATURE_UNCOMPRESSED_QUERY,
} from "@synara/contracts";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import { Effect, Scope } from "effect";
import * as HttpServer from "effect/unstable/http/HttpServer";
import { ServeError } from "effect/unstable/http/HttpServerError";
import { WebSocketServer, type WebSocket } from "ws";

export { MAX_WEBSOCKET_MESSAGE_BYTES };

const nativeUpgrades = new WeakMap<object, (accept: (socket: WebSocket) => void) => void>();

export function upgradeNativeWebSocket(source: object) {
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
      } catch (cause) {
        resume(Effect.fail(new Error("Native WebSocket upgrade failed", { cause })));
      }
    }),
    (socket) => Effect.sync(() => socket.terminate()),
  );
}

/** Node's parser owns the socket error listener until an upgrade; a peer reset before ws installs its own kills the backend. */
function handleClientSocketError(this: Socket): void {
  this.destroy();
}

function protectClientSocket(socket: Socket): void {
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
      const featureUpgradeHandler = yield* NodeHttpServer.makeUpgradeHandler(
        Effect.succeed(featureWebSocketServer),
        httpApp,
        {
          middleware: middleware as any,
          scope: serveScope,
        },
      );
      const uncompressedFeatureUpgradeHandler = yield* NodeHttpServer.makeUpgradeHandler(
        Effect.succeed(uncompressedFeatureWebSocketServer),
        httpApp,
        {
          middleware: middleware as any,
          scope: serveScope,
        },
      );
      const bootstrapUpgradeHandler = yield* NodeHttpServer.makeUpgradeHandler(
        Effect.succeed(bootstrapWebSocketServer),
        httpApp,
        {
          middleware: middleware as any,
          scope: serveScope,
        },
      );
      const upgradeHandler = (
        nodeRequest: http.IncomingMessage,
        socket: Parameters<typeof featureUpgradeHandler>[1],
        head: Parameters<typeof featureUpgradeHandler>[2],
      ) => {
        nativeUpgrades.set(nodeRequest, (accept) => {
          // Native TLS streams never negotiate per-message compression.
          bootstrapWebSocketServer.handleUpgrade(nodeRequest, socket, head, accept);
        });
        socket.once("close", () => nativeUpgrades.delete(nodeRequest));
        const dispatch = !upgradePathAllowsCompression(nodeRequest.url)
          ? bootstrapUpgradeHandler
          : upgradeOptsOutOfCompression(nodeRequest.url)
            ? uncompressedFeatureUpgradeHandler
            : featureUpgradeHandler;
        dispatch(nodeRequest, socket, head);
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
