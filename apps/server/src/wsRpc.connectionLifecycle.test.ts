import { makeGitActionRunner } from "./git/gitActionRunner";
import http from "node:http";
import { once } from "node:events";

import {
  EventId,
  COMPUTER_WS_METHODS,
  ThreadId,
  WsRpcError,
  ORCHESTRATION_STREAM_OVERFLOW_CODE,
  WS_BOOTSTRAP_METHOD,
  WS_METHODS,
  WsGitRunStackedActionRpc,
  WsServerDesktopUpdateStatusRpc,
  WsServerUpdateSettingsRpc,
  WS_BOOTSTRAP_PATH,
  WS_COMPATIBILITY_QUERY,
  WS_FEATURE_UNCOMPRESSED_QUERY,
  WS_NEGOTIATE_HTTP_PATH,
  WS_NEGOTIATE_QUERY,
  WS_PROTOCOL_EPOCH,
  WS_PROTOCOL_MAX_REVISION,
  WS_PROTOCOL_MIN_REVISION,
  type AuthSessionId,
  type ComputerEvent,
  type ServerUpdateSettingsInput,
  type WsBootstrapNegotiateResult,
} from "@synara/contracts";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Deferred, Duration, Effect, Exit, Layer, Schema, Scope, Stream } from "effect";
import { Headers, HttpRouter, HttpServerRequest } from "effect/unstable/http";
import { Rpc, RpcGroup, RpcSerialization, RpcServer } from "effect/unstable/rpc";
import { afterEach, describe, expect, it } from "vitest";
import WebSocket, { WebSocketServer, type RawData } from "ws";

import { ServerAuth, AuthError, type ServerAuthShape } from "./auth/Services/ServerAuth";
import { ServerSecretStoreLive } from "./auth/Layers/ServerSecretStore";
import {
  MAX_AUTHENTICATED_CONNECTIONS_PER_SESSION,
  SessionCredentialServiceLive,
} from "./auth/Layers/SessionCredentialService";
import {
  SessionCredentialService,
  type SessionCredentialServiceShape,
} from "./auth/Services/SessionCredentialService";
import { ServerConfig } from "./config";
import { makeBoundedNodeHttpServer, MAX_WEBSOCKET_MESSAGE_BYTES } from "./nodeHttpServer";
import { ServerSettingsService } from "./serverSettings";
import { SqlitePersistenceMemory } from "./persistence/Layers/Sqlite";
import { makeWebsocketNegotiationRouteLayer, makeWebsocketRpcRouteLayer } from "./wsRpc";
import {
  makeWsConnectionSessions,
  WS_CONNECTION_SESSION_HEADER,
  WsConnectionSessions,
  type WsConnectionSessionsShape,
  CurrentWsSessionRole,
  withoutWsConnectionSessionHeaders,
} from "./wsConnectionSessions";
import {
  authorizeRemoteDesktopUpdateSession,
  makeDesktopUpdateRpcHandlers,
} from "./desktopUpdateRpc";
import {
  bindRemoteAttachmentSession,
  CurrentManagedAttachmentPrincipal,
} from "./managedAttachmentPrincipal";
import { REMOTE_NATIVE_UNAVAILABLE } from "@synara/shared/remoteCapabilities";
import {
  WsRequestAdmissionMiddleware,
  wsRequestAdmissionMiddlewareLayer,
} from "./wsRequestAdmission";
import { makeCurrentWsFeatureCompatibilitySearchParams } from "./wsCompatibility";
import { updateWsServerSettings } from "./wsOwnerAuthorization";
import { bufferLiveUiStream } from "./wsStreamBackpressure";
import { makeCursorSafeSnapshotLiveStream } from "./wsSnapshotLiveStream";
import { ComputerEventInterests } from "./computer/computerEventInterests";
import { hostConnectionRouteLayer } from "./hostConnections/httpRoute";
import {
  RemoteSessionRegistry,
  RemoteSessionRegistryService,
} from "./remoteSessions/sessionRegistry";
import {
  HostConnectionRegistry,
  HostConnectionRegistryService,
  REMOTE_ATTACHMENT_QUERY,
} from "./hostConnections/registry";

const PingRpc = Rpc.make("test.ping", {
  payload: Schema.Struct({ label: Schema.String }),
  success: Schema.String,
});
const SlowRpc = Rpc.make("test.slow", {
  payload: Schema.Struct({}),
  success: Schema.String,
});
const BudgetStreamRpc = Rpc.make("test.budget-stream", {
  payload: Schema.Struct({ mode: Schema.Literals(["replay", "stalled", "healthy"]) }),
  success: Schema.Number,
  error: WsRpcError,
  stream: true,
});
const ConnectionIdentityRpc = Rpc.make("test.connection-identity", {
  payload: Schema.Struct({}),
  success: Schema.Struct({
    role: Schema.Literals(["owner", "client"]),
    ownerKind: Schema.Literals(["session", "local-loopback"]),
    ownerId: Schema.String,
    metadata: Schema.NullOr(Schema.String),
  }),
});
// The native dispatch witness is inert; admission must stop it before dispatch.
const NativeStateRpc = Rpc.make(COMPUTER_WS_METHODS.getState, {
  payload: Schema.Struct({}),
  success: Schema.String,
});
const PingRpcGroup = RpcGroup.make(
  PingRpc,
  SlowRpc,
  WsGitRunStackedActionRpc,
  BudgetStreamRpc,
  WsServerDesktopUpdateStatusRpc,
  WsServerUpdateSettingsRpc,
  ConnectionIdentityRpc,
  NativeStateRpc,
).middleware(WsRequestAdmissionMiddleware);

interface RunningTestServer {
  readonly origin: string;
  readonly sessions: SessionCredentialServiceShape;
  readonly remoteSessions: RemoteSessionRegistry;
  readonly logout: (sessionId: AuthSessionId) => Promise<boolean>;
  readonly transportFinalizers: { count: number };
  readonly observedRpc: { decoderCalls: number; handlerCalls: number };
  readonly observedNativeRpc: { calls: number };
  readonly observedGitAction: { started: number; finalized: number };
  readonly releaseGitAction: () => Promise<void>;
  readonly observedBudgetStream: { finalized: number };
  readonly releaseBudgetStream: () => Promise<void>;
  readonly observedSlowRpc: { started: number; completed: number; finalized: number };
  readonly connectionSessions: WsConnectionSessionsShape;
  readonly observedConnectionSessionKeys: string[];
  readonly close: () => Promise<void>;
}

const openSockets = new Set<WebSocket>();

afterEach(() => {
  for (const socket of openSockets) socket.terminate();
  openSockets.clear();
});

function connect(
  url: string,
  options?: { readonly perMessageDeflate?: boolean; readonly headers?: Record<string, string> },
): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url, {
      ...options,
      perMessageDeflate: options?.perMessageDeflate ?? false,
    });
    openSockets.add(socket);
    socket.once("open", () => resolve(socket));
    socket.once("error", reject);
    socket.once("unexpected-response", (_request, response) => {
      response.resume();
      const error = Object.assign(new Error(`Unexpected response: ${response.statusCode}`), {
        statusCode: response.statusCode,
        headers: response.headers,
      });
      reject(error);
    });
  });
}

function waitForCloseInfo(
  socket: WebSocket,
  timeoutMs = 2_000,
): Promise<{ readonly code: number; readonly reason: string }> {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(
      () => reject(new Error("Timed out waiting for socket close details")),
      timeoutMs,
    );
    socket.once("close", (code, reason) => {
      clearTimeout(timeout);
      resolve({ code, reason: reason.toString() });
    });
  });
}

function waitForRpcExit(
  socket: WebSocket,
  requestId: string,
  timeoutMs = 2_000,
): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      socket.off("message", onMessage);
      reject(new Error(`Timed out waiting for RPC exit ${requestId}`));
    }, timeoutMs);
    const onMessage = (data: RawData) => {
      const frame = JSON.parse(data.toString()) as Record<string, unknown>;
      if (frame._tag !== "Exit" || String(frame.requestId) !== requestId) return;
      clearTimeout(timeout);
      socket.off("message", onMessage);
      resolve(frame);
    };
    socket.on("message", onMessage);
  });
}

function makeRpcFrame(totalBytes: number, requestId: string): string {
  const prefix = `{"_tag":"Request","id":"${requestId}","tag":"test.ping","payload":{"label":"`;
  const suffix = `"},"headers":[]}`;
  const paddingBytes = totalBytes - Buffer.byteLength(prefix) - Buffer.byteLength(suffix);
  if (paddingBytes < 0) throw new Error("RPC frame byte budget is too small");
  const frame = `${prefix}${"x".repeat(paddingBytes)}${suffix}`;
  expect(Buffer.byteLength(frame)).toBe(totalBytes);
  return frame;
}

function sendFragment(
  socket: WebSocket,
  data: string,
  options: { readonly fin: boolean; readonly compress?: boolean },
): Promise<void> {
  return new Promise((resolve, reject) => {
    socket.send(
      data,
      { binary: false, compress: options.compress ?? false, fin: options.fin },
      (error) => (error ? reject(error) : resolve()),
    );
  });
}

function waitForClose(socket: WebSocket, timeoutMs = 2_000): Promise<void> {
  if (socket.readyState === WebSocket.CLOSED) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(
      () => reject(new Error("Timed out waiting for socket close")),
      timeoutMs,
    );
    socket.once("close", () => {
      clearTimeout(timeout);
      resolve();
    });
  });
}

function ping(socket: WebSocket, timeoutMs = 2_000): Promise<void> {
  if (socket.readyState !== WebSocket.OPEN) {
    return Promise.reject(new Error("Socket is not open"));
  }
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(
      () => reject(new Error("Timed out waiting for RPC response")),
      timeoutMs,
    );
    const onMessage = (data: RawData) => {
      const frame = JSON.parse(data.toString()) as Record<string, unknown>;
      if (frame._tag !== "Pong") return;
      clearTimeout(timeout);
      socket.off("message", onMessage);
      resolve();
    };
    socket.on("message", onMessage);
    socket.send(JSON.stringify({ _tag: "Ping" }));
  });
}

async function startTestServer(
  remoteRegistry?: HostConnectionRegistry,
): Promise<RunningTestServer> {
  const baseConfigLayer = ServerConfig.layerTest(process.cwd(), {
    prefix: "synara-ws-lifecycle-test-",
  }).pipe(Layer.provide(NodeServices.layer));
  const configLayer = Layer.effect(
    ServerConfig,
    Effect.gen(function* () {
      const config = yield* ServerConfig;
      return { ...config, authToken: "force-session-auth" };
    }),
  ).pipe(Layer.provide(baseConfigLayer));
  const sessionsLayer = SessionCredentialServiceLive.pipe(
    Layer.provide(SqlitePersistenceMemory),
    Layer.provide(ServerSecretStoreLive),
    Layer.provide(configLayer),
    Layer.provide(NodeServices.layer),
  );
  const serverAuthLayer = Layer.effect(
    ServerAuth,
    Effect.gen(function* () {
      const sessions = yield* SessionCredentialService;
      return {
        authenticateWebSocketUpgrade: (request) => {
          const token = request.url?.searchParams.get("wsToken") ?? "";
          return sessions.verifyWebSocketToken(token).pipe(
            Effect.map((session) => ({
              sessionId: session.sessionId,
              subject: session.subject,
              method: session.method,
              role: session.role,
              accessOrigin: session.accessOrigin ?? null,
              ...(session.expiresAt ? { expiresAt: session.expiresAt } : {}),
            })),
            Effect.mapError(
              (cause) => new AuthError({ message: "Unauthorized request.", status: 401, cause }),
            ),
          );
        },
        logoutSession: (sessionId) =>
          sessions
            .revoke(sessionId)
            .pipe(
              Effect.mapError(
                (cause) => new AuthError({ message: "Failed to log out session.", cause }),
              ),
            ),
      } as ServerAuthShape;
    }),
  ).pipe(Layer.provide(sessionsLayer));

  const transportFinalizers = { count: 0 };
  const observedRpc = { decoderCalls: 0, handlerCalls: 0 };
  const observedNativeRpc = { calls: 0 };
  const observedSlowRpc = { started: 0, completed: 0, finalized: 0 };
  const serializationLayer = Layer.succeed(
    RpcSerialization.RpcSerialization,
    withoutWsConnectionSessionHeaders({
      contentType: RpcSerialization.json.contentType,
      includesFraming: RpcSerialization.json.includesFraming,
      makeUnsafe: () => {
        const parser = RpcSerialization.json.makeUnsafe();
        return {
          decode: (data: Uint8Array | string) => {
            observedRpc.decoderCalls += 1;
            return parser.decode(data);
          },
          encode: parser.encode,
        };
      },
    }),
  );
  const observedGitAction = { started: 0, finalized: 0 };
  const gitRelease = await Effect.runPromise(Deferred.make<void>());
  const observedBudgetStream = { finalized: 0 };
  const budgetRelease = await Effect.runPromise(Deferred.make<void>());
  const handlerLayer = PingRpcGroup.toLayer(
    Effect.gen(function* () {
      const settings = yield* ServerSettingsService;
      const runGitAction = yield* makeGitActionRunner((input, publish) =>
        Effect.gen(function* () {
          observedGitAction.started++;
          yield* Deferred.await(gitRelease);
          yield* publish({
            ...input,
            kind: "action_finished",
            result: {
              action: "push",
              branch: { status: "skipped_not_requested" },
              commit: { status: "skipped_not_requested" },
              push: { status: "pushed" },
              pr: { status: "skipped_not_requested" },
            },
          });
        }).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              observedGitAction.finalized++;
            }),
          ),
        ),
      );
      return {
        [WS_METHODS.serverDesktopUpdateStatus]: () =>
          makeDesktopUpdateRpcHandlers(Effect.succeed(false)).status,
        [WS_METHODS.serverUpdateSettings]: (input: ServerUpdateSettingsInput) =>
          updateWsServerSettings(input, settings.updateSettingsView).pipe(
            Effect.mapError((error) => new WsRpcError({ message: error.message })),
          ),
        "test.connection-identity": (_, context) =>
          Effect.gen(function* () {
            const principal = yield* CurrentManagedAttachmentPrincipal;
            return {
              role: yield* CurrentWsSessionRole,
              ...principal,
              metadata: Headers.get(context.headers, "x-synara-test-metadata") ?? null,
            };
          }),
        [COMPUTER_WS_METHODS.getState]: () =>
          Effect.sync(() => {
            observedNativeRpc.calls += 1;
            return "native-dispatch";
          }),
        [WS_METHODS.gitRunStackedAction]: runGitAction,
        "test.budget-stream": ({
          mode,
        }: {
          readonly mode: "replay" | "stalled" | "healthy";
        }): Stream.Stream<number, WsRpcError> => {
          if (mode === "healthy") return Stream.make(42);
          if (mode === "stalled")
            return bufferLiveUiStream(
              Stream.concat(
                Stream.make(1),
                Stream.fromEffect(Deferred.await(budgetRelease)).pipe(
                  Stream.flatMap(() => Stream.make(2, 3)),
                  Stream.concat(Stream.never),
                ),
              ).pipe(
                Stream.ensuring(
                  Effect.sync(() => {
                    observedBudgetStream.finalized++;
                  }),
                ),
              ),
              { capacity: 2, overflowStrategy: "fail" },
            );
          return makeCursorSafeSnapshotLiveStream({
            subscribeLive: Effect.succeed(Stream.never),
            snapshot: Effect.succeed(0),
            snapshotSequence: (snapshot) => snapshot,
            getHighWaterSequence: Effect.succeed(1100),
            replay: () =>
              Stream.range(1, 1100).pipe(
                Stream.map((sequence) => ({
                  sequence,
                  eventId: EventId.makeUnsafe(`replay-${sequence}`),
                  aggregateKind: "thread" as const,
                  aggregateId: ThreadId.makeUnsafe("rpc-replay"),
                  occurredAt: "2026-10-06T00:00:00.000Z",
                  commandId: null,
                  causationEventId: null,
                  correlationId: null,
                  metadata: {},
                  type: "thread.activity-appended" as const,
                  payload: {
                    threadId: ThreadId.makeUnsafe("rpc-replay"),
                    activity: {
                      id: EventId.makeUnsafe(`activity-${sequence}`),
                      tone: "info" as const,
                      kind: "tool.progress",
                      summary: "progress",
                      payload: null,
                      turnId: null,
                      createdAt: "2026-10-06T00:00:00.000Z",
                    },
                  },
                })),
              ),
          }).pipe(
            Stream.take(1101),
            Stream.map((item) =>
              item.kind === "snapshot"
                ? item.snapshot
                : item.kind === "event"
                  ? item.event.sequence
                  : item.events.length,
            ),
          );
        },
        "test.ping": (_input: { readonly label: string }) =>
          Effect.sync(() => {
            observedRpc.handlerCalls += 1;
            return "ok";
          }),
        "test.slow": () =>
          Effect.gen(function* () {
            observedSlowRpc.started += 1;
            yield* Effect.sleep(Duration.seconds(30));
            observedSlowRpc.completed += 1;
            return "ok";
          }).pipe(
            Effect.ensuring(
              Effect.sync(() => {
                observedSlowRpc.finalized += 1;
              }),
            ),
          ),
      };
    }),
  ).pipe(Layer.provide(ServerSettingsService.layerTest().pipe(Layer.orDie)));
  const connectionSessions = await Effect.runPromise(makeWsConnectionSessions);
  const observedConnectionSessionKeys: string[] = [];
  const rpcHttpEffectSource = Effect.gen(function* () {
    const handlers = yield* Layer.buildWithScope(
      Layer.merge(handlerLayer, wsRequestAdmissionMiddlewareLayer).pipe(
        Layer.provideMerge(serializationLayer),
      ),
      yield* Effect.scope,
    );
    return yield* RpcServer.toHttpEffectWebsocket(PingRpcGroup).pipe(Effect.provide(handlers));
  }).pipe(
    Effect.map((httpEffect) =>
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        const sessionKey = request.headers[WS_CONNECTION_SESSION_HEADER];
        if (typeof sessionKey === "string") observedConnectionSessionKeys.push(sessionKey);
        return yield* httpEffect;
      }).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            transportFinalizers.count += 1;
          }),
        ),
      ),
    ),
  );
  // The negotiation layer owns WS_BOOTSTRAP_PATH, which the compression tests
  // also need: which underlying ws server (compressed vs uncompressed) handles
  // an upgrade is decided by path in nodeHttpServer.
  const localRoutes = Layer.merge(
    makeWebsocketNegotiationRouteLayer(),
    makeWebsocketRpcRouteLayer(rpcHttpEffectSource),
  );
  const routeLayer = (
    remoteRegistry ? Layer.merge(localRoutes, hostConnectionRouteLayer) : localRoutes
  ).pipe(Layer.provide(Layer.succeed(WsConnectionSessions, connectionSessions)));
  const scope = await Effect.runPromise(Scope.make("sequential"));
  const remoteSessions = new RemoteSessionRegistry();
  const context = await Effect.runPromise(
    Layer.buildWithScope(
      Layer.mergeAll(
        configLayer,
        sessionsLayer,
        serverAuthLayer,
        NodeServices.layer,
        Layer.succeed(RemoteSessionRegistryService, remoteSessions),
        Layer.succeed(
          HostConnectionRegistryService,
          remoteRegistry ?? new HostConnectionRegistry(),
        ),
      ),
      scope,
    ),
  );
  let nodeServer: http.Server | null = null;
  const started = await Effect.runPromise(
    Scope.provide(
      Effect.gen(function* () {
        const sessions = yield* SessionCredentialService;
        const serverAuth = yield* ServerAuth;
        const httpServer = yield* makeBoundedNodeHttpServer(
          () => {
            nodeServer = http.createServer();
            return nodeServer;
          },
          { port: 0, host: "127.0.0.1" },
        );
        const httpApp = yield* HttpRouter.toHttpEffect(routeLayer);
        yield* httpServer.serve(httpApp);
        return { sessions, serverAuth };
      }).pipe(Effect.provide(context)),
      scope,
    ),
  );
  const address = (nodeServer as http.Server | null)?.address();
  if (!address || typeof address !== "object") throw new Error("Expected server address");
  return {
    origin: `ws://127.0.0.1:${address.port}`,
    sessions: started.sessions,
    remoteSessions,
    logout: (sessionId) => Effect.runPromise(started.serverAuth.logoutSession(sessionId)),
    transportFinalizers,
    observedRpc,
    observedNativeRpc,
    observedSlowRpc,
    observedGitAction,
    observedBudgetStream,
    releaseBudgetStream: () =>
      Effect.runPromise(Deferred.succeed(budgetRelease, undefined).pipe(Effect.asVoid)),
    releaseGitAction: () =>
      Effect.runPromise(Deferred.succeed(gitRelease, undefined).pipe(Effect.asVoid)),
    connectionSessions,
    observedConnectionSessionKeys,
    close: () => Effect.runPromise(Scope.close(scope, Exit.void)),
  };
}

async function connectSession(
  server: RunningTestServer,
  ttl?: Duration.Duration,
  options?: { readonly perMessageDeflate?: boolean; readonly declineCompression?: boolean },
): Promise<{
  readonly sessionId: AuthSessionId;
  readonly token: string;
  readonly socket: WebSocket;
}> {
  const issued = await Effect.runPromise(server.sessions.issue(ttl ? { ttl } : undefined));
  const websocket = await Effect.runPromise(server.sessions.issueWebSocketToken(issued.sessionId));
  const url = new URL(featureSocketUrl(server, websocket.token));
  if (options?.declineCompression) {
    url.searchParams.set(WS_FEATURE_UNCOMPRESSED_QUERY.name, WS_FEATURE_UNCOMPRESSED_QUERY.value);
  }
  const socket = await connect(
    url.toString(),
    options?.perMessageDeflate === undefined
      ? undefined
      : { perMessageDeflate: options.perMessageDeflate },
  );
  return { sessionId: issued.sessionId, token: websocket.token, socket };
}

async function connectExistingSession(
  server: RunningTestServer,
  sessionId: AuthSessionId,
  options?: Parameters<typeof connect>[1],
): Promise<{ readonly token: string; readonly socket: WebSocket }> {
  const websocket = await Effect.runPromise(server.sessions.issueWebSocketToken(sessionId));
  const socket = await connect(featureSocketUrl(server, websocket.token), options);
  return { token: websocket.token, socket };
}

function featureSocketUrl(server: RunningTestServer, token: string): string {
  const searchParams = makeCurrentWsFeatureCompatibilitySearchParams("test-client");
  searchParams.set("wsToken", token);
  return `${server.origin}/ws?${searchParams.toString()}`;
}

function negotiateHttpUrl(
  server: RunningTestServer,
  overrides?: Readonly<Record<string, string>>,
): string {
  const searchParams = new URLSearchParams({
    [WS_NEGOTIATE_QUERY.clientBuild]: "test-client",
    [WS_NEGOTIATE_QUERY.protocolEpoch]: String(WS_PROTOCOL_EPOCH),
    [WS_NEGOTIATE_QUERY.minRevision]: String(WS_PROTOCOL_MIN_REVISION),
    [WS_NEGOTIATE_QUERY.maxRevision]: String(WS_PROTOCOL_MAX_REVISION),
    ...overrides,
  });
  const httpOrigin = server.origin.replace(/^ws:/, "http:");
  return `${httpOrigin}${WS_NEGOTIATE_HTTP_PATH}?${searchParams.toString()}`;
}

function featureSocketUrlFromNegotiation(
  server: RunningTestServer,
  negotiation: WsBootstrapNegotiateResult,
  token: string,
): string {
  const searchParams = new URLSearchParams({
    [WS_COMPATIBILITY_QUERY.clientBuild]: "test-client",
    [WS_COMPATIBILITY_QUERY.protocolEpoch]: String(negotiation.protocolEpoch),
    [WS_COMPATIBILITY_QUERY.protocolRevision]: String(negotiation.negotiatedRevision),
    [WS_COMPATIBILITY_QUERY.serverInstanceId]: negotiation.serverInstanceId,
    wsToken: token,
  });
  return `${server.origin}/ws?${searchParams.toString()}`;
}

async function waitForObserved(predicate: () => boolean, timeoutMs = 2_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() >= deadline) throw new Error("Timed out waiting for observed server state");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

describe("websocket RPC payload admission", () => {
  it("rejects feature sockets before auth or RPC decoding when negotiation is missing", async () => {
    const server = await startTestServer();
    try {
      const issued = await Effect.runPromise(server.sessions.issue());
      const websocket = await Effect.runPromise(
        server.sessions.issueWebSocketToken(issued.sessionId),
      );

      await expect(
        connect(`${server.origin}/ws?wsToken=${encodeURIComponent(websocket.token)}`),
      ).rejects.toMatchObject({ statusCode: 426 });
      expect(server.observedRpc).toEqual({ decoderCalls: 0, handlerCalls: 0 });

      const admitted = await connect(featureSocketUrl(server, websocket.token));
      await expect(ping(admitted)).resolves.toBeUndefined();
    } finally {
      await server.close();
    }
  });

  it("negotiates over HTTP and admits the feature socket in one WebSocket handshake", async () => {
    const server = await startTestServer();
    try {
      const response = await fetch(negotiateHttpUrl(server));
      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toBe("no-store");
      const negotiation = (await response.json()) as WsBootstrapNegotiateResult;
      expect(negotiation).toMatchObject({
        protocolEpoch: WS_PROTOCOL_EPOCH,
        negotiatedRevision: WS_PROTOCOL_MAX_REVISION,
      });
      expect(negotiation.serverInstanceId.length).toBeGreaterThan(0);
      expect(negotiation.capabilities).toContain("transport.http-negotiate");

      const issued = await Effect.runPromise(server.sessions.issue());
      const websocket = await Effect.runPromise(
        server.sessions.issueWebSocketToken(issued.sessionId),
      );
      const socket = await connect(
        featureSocketUrlFromNegotiation(server, negotiation, websocket.token),
      );
      await expect(ping(socket)).resolves.toBeUndefined();
    } finally {
      await server.close();
    }
  });

  it("refuses HTTP negotiation with 426 for missing or incompatible parameters", async () => {
    const server = await startTestServer();
    try {
      const missing = await fetch(
        `${server.origin.replace(/^ws:/, "http:")}${WS_NEGOTIATE_HTTP_PATH}`,
      );
      expect(missing.status).toBe(426);
      expect(await missing.json()).toMatchObject({
        code: "WS_NEGOTIATION_REQUIRED",
        retryable: false,
      });

      const staleEpoch = await fetch(
        negotiateHttpUrl(server, {
          [WS_NEGOTIATE_QUERY.protocolEpoch]: String(WS_PROTOCOL_EPOCH - 1),
        }),
      );
      expect(staleEpoch.status).toBe(426);
      expect(await staleEpoch.json()).toMatchObject({
        code: "WS_PROTOCOL_INCOMPATIBLE",
        retryable: false,
        action: "update-client",
      });

      const missingCapability = await fetch(
        negotiateHttpUrl(server, {
          [WS_NEGOTIATE_QUERY.requiredCapability]: "rpc.future-capability",
        }),
      );
      expect(missingCapability.status).toBe(426);
      expect(await missingCapability.json()).toMatchObject({
        code: "WS_CAPABILITIES_INCOMPATIBLE",
        retryable: false,
        action: "update-server",
      });
    } finally {
      await server.close();
    }
  });

  it("gates HTTP negotiation on trusted origins and reflects CORS for none else", async () => {
    const server = await startTestServer();
    try {
      // An untrusted origin must be refused before any negotiation data is
      // produced, and must never see an Access-Control-Allow-Origin header.
      const untrusted = await fetch(negotiateHttpUrl(server), {
        headers: { origin: "http://evil.example" },
      });
      expect(untrusted.status).toBe(403);
      expect(untrusted.headers.get("access-control-allow-origin")).toBeNull();
      expect(untrusted.headers.get("cache-control")).toBe("no-store");
      expect(untrusted.headers.get("vary")).toBe("Origin");

      // A lookalike of the desktop scheme is not the desktop scheme.
      const lookalike = await fetch(negotiateHttpUrl(server), {
        headers: { origin: "synara://app.evil.com" },
      });
      expect(lookalike.status).toBe(403);
      expect(lookalike.headers.get("access-control-allow-origin")).toBeNull();

      // The desktop origin is reflected, and only that origin.
      const desktop = await fetch(negotiateHttpUrl(server), {
        headers: { origin: "synara://app" },
      });
      expect(desktop.status).toBe(200);
      expect(desktop.headers.get("access-control-allow-origin")).toBe("synara://app");
      expect(desktop.headers.get("vary")).toBe("Origin");

      // No Origin at all (CLI clients) passes without reflection, matching
      // the WS upgrade's own behavior.
      const noOrigin = await fetch(negotiateHttpUrl(server));
      expect(noOrigin.status).toBe(200);
      expect(noOrigin.headers.get("access-control-allow-origin")).toBeNull();
    } finally {
      await server.close();
    }
  });

  it("lets desktop renderers read remote negotiation while retaining origin and owner admission", async () => {
    const remote = new WebSocketServer({ host: "127.0.0.1", port: 0 });
    await once(remote, "listening");
    const largeResponse = `${"a".repeat(9 * 1024 * 1024)}🦊`;
    const receivedCommands: string[] = [];
    remote.on("connection", (socket) => {
      socket.on("message", (data) => {
        receivedCommands.push(data.toString());
        socket.send(largeResponse);
      });
    });
    const address = remote.address();
    if (!address || typeof address === "string") throw new Error("Expected remote address");
    const registry = new HostConnectionRegistry();
    let dials = 0;
    registry.setConnector("mini", "Mini", async () => {
      dials++;
      const socket = new WebSocket(`ws://127.0.0.1:${address.port}`);
      await once(socket, "open");
      return {
        socket,
        compatibility: {
          protocolEpoch: WS_PROTOCOL_EPOCH,
          negotiatedRevision: WS_PROTOCOL_MAX_REVISION,
          serverBuild: "remote-build",
          serverInstanceId: "remote-instance",
          capabilities: [],
        },
        environmentId: "remote-environment",
        credential: "server-only",
        credentialExpiresAtSeconds: Date.now() / 1000 + 3600,
        transport: "lan",
        race: { outcome: "unreachable", attempts: [] },
      };
    });
    const server = await startTestServer(registry);
    const url = new URL(negotiateHttpUrl(server, { token: "force-session-auth" }));
    url.pathname = `/ws/remote/mini${WS_NEGOTIATE_HTTP_PATH}`;
    const desktopHeaders = { origin: "synara://app" };
    try {
      for (const origin of ["http://evil.example", "synara://app.evil.com"]) {
        const refused = await fetch(url, { headers: { origin } });
        expect(refused.status).toBe(403);
        expect(refused.headers.get("access-control-allow-origin")).toBeNull();
      }
      expect(dials).toBe(0);

      const desktop = await fetch(url, { headers: desktopHeaders });
      expect(desktop.status).toBe(200);
      expect(desktop.headers.get("access-control-allow-origin")).toBe("synara://app");
      expect(desktop.headers.get("vary")).toBe("Origin");
      expect(desktop.headers.get("cache-control")).toBe("no-store");
      const prepared = (await desktop.json()) as WsBootstrapNegotiateResult;
      expect(prepared).toMatchObject({
        serverInstanceId: "remote-instance",
        remoteAttachmentId: expect.any(String),
      });
      expect(dials).toBe(1);

      const rendererUrl = new URL(`${server.origin}/ws/remote/mini/ws`);
      rendererUrl.searchParams.set("token", "force-session-auth");
      rendererUrl.searchParams.set(REMOTE_ATTACHMENT_QUERY, prepared.remoteAttachmentId!);
      rendererUrl.searchParams.set(
        WS_COMPATIBILITY_QUERY.serverInstanceId,
        prepared.serverInstanceId,
      );
      await expect(
        connect(rendererUrl.toString(), { headers: { origin: "http://evil.example" } }),
      ).rejects.toMatchObject({ statusCode: 403 });
      rendererUrl.searchParams.delete("token");
      await expect(
        connect(rendererUrl.toString(), { headers: desktopHeaders }),
      ).rejects.toMatchObject({ statusCode: 401 });
      const pairedClient = await Effect.runPromise(server.sessions.issue({ role: "client" }));
      const pairedTicket = await Effect.runPromise(
        server.sessions.issueWebSocketToken(pairedClient.sessionId),
      );
      rendererUrl.searchParams.set("wsToken", pairedTicket.token);
      await expect(
        connect(rendererUrl.toString(), { headers: desktopHeaders }),
      ).rejects.toMatchObject({ statusCode: 403 });
      rendererUrl.searchParams.delete("wsToken");
      rendererUrl.searchParams.set("token", "force-session-auth");
      const renderer = await connect(rendererUrl.toString(), { headers: desktopHeaders });
      const received = once(renderer, "message");
      renderer.send("snapshot");
      expect((await received)[0].toString()).toBe(largeResponse);
      expect(renderer.readyState).toBe(WebSocket.OPEN);
      const oversizedClosed = waitForCloseInfo(renderer);
      renderer.send(Buffer.alloc(MAX_WEBSOCKET_MESSAGE_BYTES + 1), { binary: false });
      await expect(oversizedClosed).resolves.toMatchObject({ code: 1009 });
      expect(receivedCommands).toEqual(["snapshot"]);

      const noOrigin = await fetch(url);
      expect(noOrigin.status).toBe(200);
      expect(noOrigin.headers.get("access-control-allow-origin")).toBeNull();
      expect(dials).toBe(2);

      url.searchParams.set(WS_NEGOTIATE_QUERY.minRevision, "invalid");
      const incompatible = await fetch(url, { headers: desktopHeaders });
      expect(incompatible.status).toBe(426);
      expect(incompatible.headers.get("access-control-allow-origin")).toBe("synara://app");
      url.searchParams.set(WS_NEGOTIATE_QUERY.minRevision, String(WS_PROTOCOL_MIN_REVISION));

      const client = await Effect.runPromise(server.sessions.issue({ role: "client" }));
      const ticket = await Effect.runPromise(server.sessions.issueWebSocketToken(client.sessionId));
      url.searchParams.set("wsToken", ticket.token);
      const forbidden = await fetch(url, { headers: desktopHeaders });
      expect(forbidden.status).toBe(403);
      expect(dials).toBe(2);

      url.searchParams.delete("wsToken");
      url.searchParams.delete("token");
      const unauthorized = await fetch(url, { headers: desktopHeaders });
      expect(unauthorized.status).toBe(401);
      expect(dials).toBe(2);

      registry.setConnector("offline", "Offline", async () => {
        throw new Error("Remote is offline");
      });
      url.pathname = `/ws/remote/offline${WS_NEGOTIATE_HTTP_PATH}`;
      url.searchParams.set("token", "force-session-auth");
      const unavailable = await fetch(url, { headers: desktopHeaders });
      expect(unavailable.status).toBe(503);
      expect(unavailable.headers.get("access-control-allow-origin")).toBe("synara://app");
      expect(await unavailable.text()).toBe("Remote host unavailable");
    } finally {
      registry.closeAll();
      for (const socket of remote.clients) socket.terminate();
      remote.close();
      await server.close();
    }
  });

  it("rejects numeric negotiation params the RPC schema would reject", async () => {
    const server = await startTestServer();
    try {
      // Number() accepts hex and exponential notation; Schema.Int does not.
      // The two transports must decode identically.
      for (const raw of ["0x1", "1e0", " 1 ", "+1", "1.0"]) {
        const response = await fetch(
          negotiateHttpUrl(server, { [WS_NEGOTIATE_QUERY.minRevision]: raw }),
        );
        expect(response.status, raw).toBe(426);
        expect(await response.json(), raw).toMatchObject({ code: "WS_NEGOTIATION_REQUIRED" });
      }
    } finally {
      await server.close();
    }
  });

  it("keeps the legacy bootstrap socket negotiating for older clients", async () => {
    const server = await startTestServer();
    try {
      const socket = await connect(`${server.origin}${WS_BOOTSTRAP_PATH}`);
      const exit = new Promise<Record<string, unknown>>((resolve, reject) => {
        const timeout = setTimeout(
          () => reject(new Error("Timed out waiting for bootstrap negotiation exit")),
          2_000,
        );
        socket.on("message", (data: RawData) => {
          const frame = JSON.parse(data.toString()) as Record<string, unknown>;
          if (frame._tag !== "Exit") return;
          clearTimeout(timeout);
          resolve(frame);
        });
      });
      socket.send(
        JSON.stringify({
          _tag: "Request",
          id: "1",
          tag: WS_BOOTSTRAP_METHOD,
          payload: {
            protocolEpoch: WS_PROTOCOL_EPOCH,
            minRevision: WS_PROTOCOL_MIN_REVISION,
            maxRevision: WS_PROTOCOL_MAX_REVISION,
            clientBuild: "legacy-client",
            requiredCapabilities: [],
          },
          headers: [],
        }),
      );

      const frame = await exit;
      expect(frame.exit).toMatchObject({
        _tag: "Success",
        value: {
          protocolEpoch: WS_PROTOCOL_EPOCH,
          negotiatedRevision: WS_PROTOCOL_MAX_REVISION,
        },
      });
    } finally {
      await server.close();
    }
  });

  it("admits an unfragmented message just below the byte ceiling", async () => {
    const server = await startTestServer();
    try {
      const connected = await connectSession(server);
      const frame = makeRpcFrame(MAX_WEBSOCKET_MESSAGE_BYTES - 1, "101");
      const exit = waitForRpcExit(connected.socket, "101");

      connected.socket.send(frame, { binary: false, compress: false });
      await exit;

      expect(server.observedRpc).toEqual({ decoderCalls: 1, handlerCalls: 1 });
      expect(connected.socket.readyState).toBe(WebSocket.OPEN);
    } finally {
      await server.close();
    }
  });

  it("assembles a fragmented message below the byte ceiling exactly once", async () => {
    const server = await startTestServer();
    try {
      const connected = await connectSession(server);
      const frame = makeRpcFrame(MAX_WEBSOCKET_MESSAGE_BYTES - 1, "102");
      const splitAt = Math.floor(frame.length / 2);

      await sendFragment(connected.socket, frame.slice(0, splitAt), { fin: false });
      await new Promise((resolve) => setImmediate(resolve));
      expect(server.observedRpc).toEqual({ decoderCalls: 0, handlerCalls: 0 });
      expect(connected.socket.readyState).toBe(WebSocket.OPEN);

      const exit = waitForRpcExit(connected.socket, "102");
      await sendFragment(connected.socket, frame.slice(splitAt), { fin: true });
      await exit;

      expect(server.observedRpc).toEqual({ decoderCalls: 1, handlerCalls: 1 });
    } finally {
      await server.close();
    }
  });

  it("closes an unfragmented oversized message before RPC decoding", async () => {
    const server = await startTestServer();
    try {
      const connected = await connectSession(server);
      const finalizersBefore = server.transportFinalizers.count;
      const close = waitForCloseInfo(connected.socket);

      connected.socket.send(makeRpcFrame(MAX_WEBSOCKET_MESSAGE_BYTES + 1, "103"), {
        binary: false,
        compress: false,
      });

      await expect(close).resolves.toMatchObject({ code: 1009 });
      await waitForObserved(() => server.transportFinalizers.count >= finalizersBefore + 1);
      expect(server.observedRpc).toEqual({ decoderCalls: 0, handlerCalls: 0 });

      const recovery = await connectSession(server);
      const recoveryExit = waitForRpcExit(recovery.socket, "104");
      recovery.socket.send(makeRpcFrame(256, "104"), {
        binary: false,
        compress: false,
      });
      await recoveryExit;
      expect(server.observedRpc).toEqual({ decoderCalls: 1, handlerCalls: 1 });
    } finally {
      await server.close();
    }
  });

  it("closes a fragmented message when its aggregate bytes cross the ceiling", async () => {
    const server = await startTestServer();
    try {
      const connected = await connectSession(server);
      const frame = makeRpcFrame(MAX_WEBSOCKET_MESSAGE_BYTES + 1, "105");
      const splitAt = Math.floor(frame.length / 2);
      expect(Buffer.byteLength(frame.slice(0, splitAt))).toBeLessThan(MAX_WEBSOCKET_MESSAGE_BYTES);
      expect(Buffer.byteLength(frame.slice(splitAt))).toBeLessThan(MAX_WEBSOCKET_MESSAGE_BYTES);

      await sendFragment(connected.socket, frame.slice(0, splitAt), { fin: false });
      await new Promise((resolve) => setImmediate(resolve));
      expect(server.observedRpc).toEqual({ decoderCalls: 0, handlerCalls: 0 });
      expect(connected.socket.readyState).toBe(WebSocket.OPEN);

      const finalizersBefore = server.transportFinalizers.count;
      const close = waitForCloseInfo(connected.socket);
      void sendFragment(connected.socket, frame.slice(splitAt), { fin: true }).catch(() => {});

      await expect(close).resolves.toMatchObject({ code: 1009 });
      await waitForObserved(() => server.transportFinalizers.count >= finalizersBefore + 1);
      expect(server.observedRpc).toEqual({ decoderCalls: 0, handlerCalls: 0 });
    } finally {
      await server.close();
    }
  });
});

describe("websocket permessage-deflate negotiation", () => {
  it("never negotiates compression on the pre-auth bootstrap socket", async () => {
    const server = await startTestServer();
    try {
      // Offer compression on the bootstrap path: the server must decline the
      // extension (compression is a post-authentication privilege; pre-auth
      // connections must not be able to multiply per-connection zlib memory).
      const bootstrapSocket = await connect(`${server.origin}/ws/bootstrap`, {
        perMessageDeflate: true,
      });
      expect(bootstrapSocket.extensions).not.toContain("permessage-deflate");
      bootstrapSocket.terminate();
    } finally {
      await server.close();
    }
  });

  it("declines compression on every spelling the router still routes to bootstrap", async () => {
    const server = await startTestServer();
    try {
      // The router matches case-insensitively and normalizes duplicate
      // slashes, percent-encoding, and `;params`; the upgrade dispatcher must
      // use the same semantics or an alias would reach bootstrap compressed.
      for (const alias of [
        "/WS/BOOTSTRAP",
        "/ws//bootstrap",
        "/ws/%62ootstrap",
        "/ws/bootstrap;sid=1",
        // Absolute-form targets cannot be expressed through a ws:// client
        // URL; nodeHttpServer.upgradePath.test.ts covers them directly.
      ]) {
        const socket = await connect(`${server.origin}${alias}`, { perMessageDeflate: true });
        expect(socket.extensions, alias).not.toContain("permessage-deflate");
        socket.terminate();
      }
    } finally {
      await server.close();
    }
  });

  it("negotiates compression when the client offers it and serves RPC over the compressed socket", async () => {
    const server = await startTestServer();
    try {
      const connected = await connectSession(server, undefined, { perMessageDeflate: true });
      expect(connected.socket.extensions).toContain("permessage-deflate");

      const exit = waitForRpcExit(connected.socket, "201");
      connected.socket.send(makeRpcFrame(256, "201"));
      await exit;
      expect(server.observedRpc).toEqual({ decoderCalls: 1, handlerCalls: 1 });
    } finally {
      await server.close();
    }
  });

  it("serves a client that declines compression uncompressed even when it offers it", async () => {
    const server = await startTestServer();
    try {
      const connected = await connectSession(server, undefined, {
        perMessageDeflate: true,
        declineCompression: true,
      });
      expect(connected.socket.extensions).not.toContain("permessage-deflate");

      const exit = waitForRpcExit(connected.socket, "205");
      connected.socket.send(makeRpcFrame(256, "205"), { binary: false, compress: false });
      await exit;
      expect(server.observedRpc).toEqual({ decoderCalls: 1, handlerCalls: 1 });
    } finally {
      await server.close();
    }
  });

  it("keeps authentication and the payload ceiling on the uncompressed feature socket", async () => {
    const server = await startTestServer();
    try {
      // Compatible, flagged, but no token: refused exactly like any feature socket.
      const unauthenticated = new URL(featureSocketUrl(server, "invalid-token"));
      unauthenticated.searchParams.delete("wsToken");
      unauthenticated.searchParams.set(
        WS_FEATURE_UNCOMPRESSED_QUERY.name,
        WS_FEATURE_UNCOMPRESSED_QUERY.value,
      );
      await expect(connect(unauthenticated.toString())).rejects.toMatchObject({
        statusCode: 401,
      });

      const connected = await connectSession(server, undefined, { declineCompression: true });
      const close = waitForCloseInfo(connected.socket);
      connected.socket.send(makeRpcFrame(MAX_WEBSOCKET_MESSAGE_BYTES + 1, "206"), {
        binary: false,
        compress: false,
      });
      await expect(close).resolves.toMatchObject({ code: 1009 });
      expect(server.observedRpc).toEqual({ decoderCalls: 0, handlerCalls: 0 });
    } finally {
      await server.close();
    }
  });

  it("ignores the flag on the bootstrap route and anything but its exact value", async () => {
    const server = await startTestServer();
    try {
      const bootstrap = await connect(
        `${server.origin}${WS_BOOTSTRAP_PATH}?${WS_FEATURE_UNCOMPRESSED_QUERY.name}=0`,
        { perMessageDeflate: true },
      );
      expect(bootstrap.extensions).not.toContain("permessage-deflate");
      bootstrap.terminate();

      // Any other value keeps the default: compression, as for every client without it.
      const issued = await Effect.runPromise(server.sessions.issue());
      const websocket = await Effect.runPromise(
        server.sessions.issueWebSocketToken(issued.sessionId),
      );
      const url = new URL(featureSocketUrl(server, websocket.token));
      url.searchParams.set(WS_FEATURE_UNCOMPRESSED_QUERY.name, "true");
      const socket = await connect(url.toString(), { perMessageDeflate: true });
      expect(socket.extensions).toContain("permessage-deflate");
    } finally {
      await server.close();
    }
  });

  it("still serves clients that do not offer compression", async () => {
    const server = await startTestServer();
    try {
      const connected = await connectSession(server, undefined, { perMessageDeflate: false });
      expect(connected.socket.extensions).not.toContain("permessage-deflate");

      const exit = waitForRpcExit(connected.socket, "202");
      connected.socket.send(makeRpcFrame(256, "202"), { binary: false, compress: false });
      await exit;
      expect(server.observedRpc).toEqual({ decoderCalls: 1, handlerCalls: 1 });
    } finally {
      await server.close();
    }
  });

  it("enforces the payload ceiling on the decompressed size of a compressed message", async () => {
    const server = await startTestServer();
    try {
      const connected = await connectSession(server, undefined, { perMessageDeflate: true });
      expect(connected.socket.extensions).toContain("permessage-deflate");
      const close = waitForCloseInfo(connected.socket);

      // Highly compressible oversized frame: tiny on the wire, over the limit inflated.
      connected.socket.send(makeRpcFrame(MAX_WEBSOCKET_MESSAGE_BYTES + 1, "203"), {
        binary: false,
        compress: true,
      });

      await expect(close).resolves.toMatchObject({ code: 1009 });
      expect(server.observedRpc).toEqual({ decoderCalls: 0, handlerCalls: 0 });
    } finally {
      await server.close();
    }
  });

  it("closes a fragmented compressed message whose decompressed aggregate crosses the ceiling", async () => {
    const server = await startTestServer();
    try {
      const connected = await connectSession(server, undefined, { perMessageDeflate: true });
      expect(connected.socket.extensions).toContain("permessage-deflate");
      const frame = makeRpcFrame(MAX_WEBSOCKET_MESSAGE_BYTES + 1, "204");
      const splitAt = Math.floor(frame.length / 2);
      const close = waitForCloseInfo(connected.socket);

      await sendFragment(connected.socket, frame.slice(0, splitAt), {
        fin: false,
        compress: true,
      });
      void sendFragment(connected.socket, frame.slice(splitAt), {
        fin: true,
        compress: true,
      }).catch(() => {});

      await expect(close).resolves.toMatchObject({ code: 1009 });
      expect(server.observedRpc).toEqual({ decoderCalls: 0, handlerCalls: 0 });
    } finally {
      await server.close();
    }
  });
});

describe("websocketRpcRouteLayer connection lifecycle", () => {
  it("serves marked remote legacy sessions while billing enforcement is off", async () => {
    const server = await startTestServer();
    try {
      const issued = await Effect.runPromise(
        server.sessions.issue({ role: "owner", accessOrigin: "remote" }),
      );
      const { socket } = await connectExistingSession(server, issued.sessionId);
      const exit = waitForRpcExit(socket, "801");
      socket.send(makeRpcFrame(256, "801"));
      expect(await exit).toMatchObject({ exit: { _tag: "Success", value: "ok" } });

      server.remoteSessions.closeAll("Remote authorization unavailable");
      const afterPause = waitForRpcExit(socket, "802");
      socket.send(makeRpcFrame(256, "802"));
      expect(await afterPause).toMatchObject({ exit: { _tag: "Success", value: "ok" } });
      expect(server.remoteSessions.list()).toEqual([]);
    } finally {
      await server.close();
    }
  });

  it("rejects remote and unknown sessions without a fresh enforced lease while positively local sessions work", async () => {
    const server = await startTestServer();
    server.remoteSessions.setRemoteBillingEnforced(true);
    let requestId = 810;
    try {
      for (const lease of ["missing", "expired"] as const) {
        const release =
          lease === "expired"
            ? server.remoteSessions.registerAdmissionGuard({ available: () => false })
            : undefined;
        try {
          for (const role of ["owner", "client"] as const) {
            for (const accessOrigin of ["remote", null] as const) {
              const remote = await Effect.runPromise(server.sessions.issue({ role, accessOrigin }));
              await expect(connectExistingSession(server, remote.sessionId)).rejects.toMatchObject({
                statusCode: 503,
              });
            }
          }
          for (const accessOrigin of ["local"] as const) {
            const local = await Effect.runPromise(
              server.sessions.issue({ role: "owner", accessOrigin }),
            );
            const { socket } = await connectExistingSession(server, local.sessionId);
            const id = String(requestId++);
            const exit = waitForRpcExit(socket, id);
            socket.send(makeRpcFrame(256, id));
            expect(await exit).toMatchObject({ exit: { _tag: "Success", value: "ok" } });
            const closed = waitForClose(socket);
            socket.close();
            await closed;
          }
        } finally {
          release?.();
        }
      }
      expect(server.observedRpc.handlerCalls).toBe(2);
    } finally {
      await server.close();
    }
  });

  it.each(["remote", null] as const)(
    "closes a live %s socket on lease loss and reuses its durable credential after recovery",
    async (accessOrigin) => {
      const server = await startTestServer();
      server.remoteSessions.setRemoteBillingEnforced(true);
      let available = true;
      const release = server.remoteSessions.registerAdmissionGuard({ available: () => available });
      try {
        const remote = await Effect.runPromise(
          server.sessions.issue({ role: "owner", accessOrigin }),
        );
        const connected = await connectExistingSession(server, remote.sessionId);
        const exit = waitForRpcExit(connected.socket, "821");
        connected.socket.send(makeRpcFrame(256, "821"));
        expect(await exit).toMatchObject({ exit: { _tag: "Success", value: "ok" } });
        const survivors: WebSocket[] = [];
        for (const accessOrigin of ["local"] as const) {
          const issued = await Effect.runPromise(
            server.sessions.issue({ role: "owner", accessOrigin }),
          );
          survivors.push((await connectExistingSession(server, issued.sessionId)).socket);
        }

        const closed = waitForClose(connected.socket);
        available = false;
        server.remoteSessions.closeAll("Remote authorization unavailable");
        await closed;
        expect(connected.socket.readyState).toBe(WebSocket.CLOSED);
        expect((await Effect.runPromise(server.sessions.verify(remote.token))).accessOrigin).toBe(
          accessOrigin,
        );
        await expect(connectExistingSession(server, remote.sessionId)).rejects.toMatchObject({
          statusCode: 503,
        });
        for (const socket of survivors) await expect(ping(socket)).resolves.toBeUndefined();

        available = true;
        const recovered = await connectExistingSession(server, remote.sessionId);
        const recoveredExit = waitForRpcExit(recovered.socket, "822");
        recovered.socket.send(makeRpcFrame(256, "822"));
        expect(await recoveredExit).toMatchObject({ exit: { _tag: "Success", value: "ok" } });
        expect(server.remoteSessions.list()).toEqual([]);
        expect(server.remoteSessions.size).toBe(0);
      } finally {
        release();
        await server.close();
      }
    },
  );

  it("admits updater status only for an authenticated owner or approved remote RPC lease", async () => {
    const server = await startTestServer();
    const release: Array<() => void> = [];
    let nextId = 700;
    const updaterStatus = (socket: WebSocket, headers: Array<[string, string]> = []) => {
      const frame = new Promise<Record<string, unknown>>((resolve, reject) => {
        const timeout = setTimeout(() => reject(new Error("Updater RPC did not respond")), 2_000);
        socket.once("message", (data: RawData) => {
          clearTimeout(timeout);
          resolve(JSON.parse(data.toString()) as Record<string, unknown>);
        });
      });
      socket.send(
        JSON.stringify({
          _tag: "Request",
          id: String(nextId++),
          tag: WS_METHODS.serverDesktopUpdateStatus,
          payload: {},
          headers,
        }),
      );
      return frame;
    };
    try {
      for (const kind of ["owner", "client", "resource", "approved-remote"] as const) {
        const issued = await Effect.runPromise(
          server.sessions.issue({ role: kind === "owner" ? "owner" : "client" }),
        );
        if (kind === "approved-remote")
          release.push(authorizeRemoteDesktopUpdateSession(issued.sessionId));
        if (kind === "resource")
          release.push(
            bindRemoteAttachmentSession(issued.sessionId, {
              environmentId: "environment",
              rootFingerprint: "root",
              userId: "user",
              deviceJkt: "device",
              trustGeneration: 1,
            }),
          );
        const { socket } = await connectExistingSession(server, issued.sessionId, {
          // The authenticated upgrade must overwrite a client-supplied connection-session key.
          headers: { [WS_CONNECTION_SESSION_HEADER]: "owner:forged" },
        });
        const response = await updaterStatus(socket);
        expect(response._tag).toBe("Exit");
        expect(response.exit).toMatchObject({
          _tag: kind === "owner" || kind === "approved-remote" ? "Success" : "Failure",
        });
        if (kind === "owner") {
          // Logical metadata cannot replace the owner identity from the upgrade.
          const forged = await updaterStatus(socket, [
            [WS_CONNECTION_SESSION_HEADER, "owner:forged"],
          ]);
          expect(forged.exit).toMatchObject({ _tag: "Success" });
        }
        socket.close();
        await waitForClose(socket);
      }
    } finally {
      release.forEach((dispose) => dispose());
      await server.close();
    }
  });

  it.each(["local", "remote"] as const)(
    "reserves machine account changes for authenticated owners over %s sockets",
    async (accessOrigin) => {
      const server = await startTestServer();
      let requestId = 700;
      const update = (socket: WebSocket, payload: ServerUpdateSettingsInput) => {
        const id = String(requestId++);
        const exit = waitForRpcExit(socket, id);
        socket.send(
          JSON.stringify({
            _tag: "Request",
            id,
            tag: WS_METHODS.serverUpdateSettings,
            payload,
            headers: [[WS_CONNECTION_SESSION_HEADER, "owner:forged"]],
          }),
        );
        return exit;
      };
      const account = { id: "work", label: "Work", homePath: "", shadowHomePath: "" };
      const accountChanges: ServerUpdateSettingsInput[] = [
        { providerInstances: { codex_work: { driver: "codex" } } },
        { providerInstanceChanges: { codex_side: { before: null, after: { driver: "codex" } } } },
        { codexAccountChanges: [{ accountId: account.id, before: null, after: account }] },
        { providers: { codex: { accounts: [account] } } },
        { providers: { codex: { selectedAccountId: account.id } } },
        { providers: { codex: { homePath: "" } } },
        { providers: { claudeAgent: { homePath: "" } } },
        { providers: { cursor: { apiEndpoint: "" } } },
        { providers: { opencode: { serverUrl: "" } } },
        { providers: { opencode: { serverPassword: "" } } },
        { providers: { pi: { agentDir: "" } } },
        { providers: { omp: { agentDir: "" } } },
        { legacyProviders: { codex: { accounts: [account] } } },
        { legacyProviderInstances: { codex_old: { driver: "codex" } } },
      ];

      try {
        for (const role of ["client", "owner"] as const) {
          const issued = await Effect.runPromise(server.sessions.issue({ role, accessOrigin }));
          const { socket } = await connectExistingSession(server, issued.sessionId);
          expect(
            await update(socket, {
              enableAssistantStreaming: false,
              providers: { claudeAgent: { enableArtifacts: true } },
            }),
          ).toMatchObject({
            exit: { _tag: "Success", value: { enableAssistantStreaming: false } },
          });
          for (const change of accountChanges) {
            const response = await update(socket, change);
            if (role === "owner") {
              expect(response).toMatchObject({ exit: { _tag: "Success" } });
            } else {
              expect(response).toMatchObject({ exit: { _tag: "Failure" } });
              expect(JSON.stringify(response.exit)).toContain(
                "Owner authorization is required for this operation.",
              );
            }
          }
          socket.close();
          await waitForClose(socket);
        }
      } finally {
        await server.close();
      }
    },
  );

  it("keeps remote identity and native-method restrictions bound to the upgraded socket", async () => {
    const server = await startTestServer();
    const remote = await Effect.runPromise(server.sessions.issue({ role: "client" }));
    const release = bindRemoteAttachmentSession(remote.sessionId, {
      environmentId: "rpc-identity-environment",
      rootFingerprint: "rpc-identity-root",
      userId: "rpc-identity-owner",
      deviceJkt: "rpc-identity-device",
      trustGeneration: 1,
    });
    let nextId = 800;
    const request = (socket: WebSocket, tag: string, headers: Array<[string, string]> = []) => {
      const id = String(nextId++);
      const exit = waitForRpcExit(socket, id);
      socket.send(JSON.stringify({ _tag: "Request", id, tag, payload: {}, headers }));
      return exit;
    };
    try {
      const owner = await Effect.runPromise(server.sessions.issue({ role: "owner" }));
      const { socket: ownerSocket } = await connectExistingSession(server, owner.sessionId);
      const ownerKey = server.observedConnectionSessionKeys.at(-1)!;
      const { socket } = await connectExistingSession(server, remote.sessionId);
      const remoteKey = server.observedConnectionSessionKeys.at(-1)!;
      const principal = server.connectionSessions.lookup(remoteKey)!.attachmentPrincipal;

      // Positive controls prove both dispatch and the approved remote connection work.
      expect((await request(ownerSocket, COMPUTER_WS_METHODS.getState)).exit).toMatchObject({
        _tag: "Success",
        value: "native-dispatch",
      });
      expect((await request(socket, "test.connection-identity")).exit).toMatchObject({
        _tag: "Success",
        value: { role: "client", ...principal, metadata: null },
      });
      for (const headers of [
        [],
        [[WS_CONNECTION_SESSION_HEADER, "unknown-session"]],
        [[WS_CONNECTION_SESSION_HEADER.toUpperCase(), ownerKey]],
        [
          [WS_CONNECTION_SESSION_HEADER, ownerKey],
          [WS_CONNECTION_SESSION_HEADER, "unknown-session"],
        ],
      ] satisfies Array<Array<[string, string]>>) {
        const denied = await request(socket, COMPUTER_WS_METHODS.getState, headers);
        expect(denied.exit).toMatchObject({ _tag: "Failure" });
        expect(JSON.stringify(denied.exit)).toContain(REMOTE_NATIVE_UNAVAILABLE);
        expect(
          (
            await request(socket, "test.connection-identity", [
              ...headers,
              ["x-synara-test-metadata", "retained"],
            ])
          ).exit,
        ).toMatchObject({
          _tag: "Success",
          value: { role: "client", ...principal, metadata: "retained" },
        });
      }
      expect(server.observedNativeRpc.calls).toBe(1);
    } finally {
      release();
      await server.close();
    }
  });

  it("exposes the authenticated session to RPC handlers for the connection lifetime", async () => {
    const server = await startTestServer();
    try {
      // Regression: RPC handlers run on fibers forked from the layer-build
      // scope, so the upgrade's authenticated role/principal must travel via
      // the connection-session registry, not fiber context (the owner-only
      // external MCP methods failed for everyone when this broke).
      const issued = await Effect.runPromise(server.sessions.issue({ role: "owner" }));
      const websocket = await Effect.runPromise(
        server.sessions.issueWebSocketToken(issued.sessionId),
      );
      const socket = await connect(featureSocketUrl(server, websocket.token));

      expect(server.observedConnectionSessionKeys).toHaveLength(1);
      const sessionKey = server.observedConnectionSessionKeys[0]!;
      expect(server.connectionSessions.lookup(sessionKey)).toEqual({
        role: "owner",
        attachmentPrincipal: { ownerKind: "session", ownerId: issued.sessionId },
        desktopUpdateAuthority: `owner:${issued.sessionId}`,
      });

      // A client may read Computer state without ever subscribing to its
      // event stream. The socket scope must still release the remembered view.
      const interests = new ComputerEventInterests(server.connectionSessions.onClose);
      const event = {
        type: "computer.thread-state",
        state: { threadId: "state-only-view" },
      } as ComputerEvent;
      interests.watch(sessionKey, "state-only-view");
      expect(interests.accepts(sessionKey, event)).toBe(true);

      socket.close();
      await waitForClose(socket);
      await waitForObserved(() => server.connectionSessions.lookup(sessionKey) === undefined);
      expect(interests.accepts(sessionKey, event)).toBe(false);
    } finally {
      await server.close();
    }
  }, 4_000);

  it("ACKs finite replay over real RPC and isolates a no-ACK live overflow", async () => {
    const server = await startTestServer();
    const pendingAcks = new Set<ReturnType<typeof setTimeout>>();
    try {
      const { socket } = await connectSession(server);
      const replay: number[] = [];
      const healthy: number[] = [];
      const exits = new Map<string, unknown>();
      let stalledBatch = false;
      socket.on("message", (data: RawData) => {
        const frame = JSON.parse(data.toString());
        const id = String(frame.requestId);
        if (frame._tag === "Exit") exits.set(id, frame.exit);
        if (frame._tag !== "Chunk") return;
        if (id === "510") {
          stalledBatch = true;
          return; // No ACK: the first live batch must remain budgeted.
        }
        if (id === "511") replay.push(...frame.values);
        if (id === "512") healthy.push(...frame.values);
        const timer = setTimeout(() => {
          pendingAcks.delete(timer);
          socket.send(JSON.stringify({ _tag: "Ack", requestId: frame.requestId }));
        }, 1);
        pendingAcks.add(timer);
      });
      const request = (id: string, mode: string) =>
        socket.send(
          JSON.stringify({
            _tag: "Request",
            id,
            tag: "test.budget-stream",
            payload: { mode },
            headers: [],
          }),
        );
      request("510", "stalled");
      request("511", "replay");
      await waitForObserved(() => stalledBatch);
      await server.releaseBudgetStream();
      await waitForObserved(() => server.observedBudgetStream.finalized === 1);
      // Let RpcServer pull again to observe the already-failed subscription.
      socket.send(JSON.stringify({ _tag: "Ack", requestId: "510" }));
      await waitForObserved(() => exits.has("510") && exits.has("511"));
      expect(JSON.stringify(exits.get("510"))).toContain(ORCHESTRATION_STREAM_OVERFLOW_CODE);
      expect(replay).toEqual(Array.from({ length: 1101 }, (_, sequence) => sequence));
      request("512", "healthy");
      await waitForObserved(() => exits.has("512"));
      expect(healthy).toEqual([42]);
      expect(socket.readyState).toBe(WebSocket.OPEN);
    } finally {
      for (const timer of pendingAcks) clearTimeout(timer);
      await server.close();
    }
  }, 5_000);

  it("reattaches to one Git action after the actual WebSocket closes", async () => {
    const server = await startTestServer();
    try {
      const first = await connectSession(server);
      const input = {
        actionId: "socket-reconnect",
        cwd: "/repo",
        action: "push",
        recoverable: true,
      };
      first.socket.send(
        JSON.stringify({
          _tag: "Request",
          id: "300",
          tag: WS_METHODS.gitRunStackedAction,
          payload: input,
          headers: [],
        }),
      );
      await waitForObserved(() => server.observedGitAction.started === 1);
      const closed = waitForClose(first.socket);
      first.socket.terminate();
      await closed;
      await waitForObserved(() => server.transportFinalizers.count >= 1);
      expect(server.observedGitAction.finalized).toBe(0);

      // Finish while no socket is observing, then recover the retained result.
      await server.releaseGitAction();
      await waitForObserved(() => server.observedGitAction.finalized === 1);
      const second = await connectExistingSession(server, first.sessionId);
      const events: unknown[] = [];
      second.socket.on("message", (data: RawData) => {
        const frame = JSON.parse(data.toString());
        if (frame._tag === "Chunk") {
          events.push(...frame.values);
          second.socket.send(JSON.stringify({ _tag: "Ack", requestId: frame.requestId }));
        }
      });
      const exit = waitForRpcExit(second.socket, "301");
      second.socket.send(
        JSON.stringify({
          _tag: "Request",
          id: "301",
          tag: WS_METHODS.gitRunStackedAction,
          payload: { ...input, resume: true },
          headers: [],
        }),
      );
      await exit;
      expect(events).toEqual([
        expect.objectContaining({
          actionId: input.actionId,
          kind: "action_finished",
          result: expect.objectContaining({ push: { status: "pushed" } }),
        }),
      ]);
      expect(server.observedGitAction).toEqual({ started: 1, finalized: 1 });
    } finally {
      await server.close();
    }
  });

  it("closes with an established socket and finalizes its RPC work", async () => {
    const server = await startTestServer();
    let serverClosed = false;
    try {
      const connected = await connectSession(server);
      connected.socket.send(
        JSON.stringify({
          _tag: "Request",
          id: "200",
          tag: "test.slow",
          payload: {},
          headers: [],
        }),
      );
      await waitForObserved(() => server.observedSlowRpc.started === 1);
      const socketClosed = waitForClose(connected.socket);

      await expect(server.close()).resolves.toBeUndefined();
      serverClosed = true;
      await socketClosed;

      expect(server.observedSlowRpc).toEqual({
        started: 1,
        completed: 0,
        finalized: 1,
      });
      expect(server.transportFinalizers.count).toBeGreaterThanOrEqual(1);
    } finally {
      if (!serverClosed) await server.close();
    }
  }, 2_000);

  it("interrupts and finalizes cancelled request work exactly once", async () => {
    const server = await startTestServer();
    try {
      const connected = await connectSession(server);
      connected.socket.send(
        JSON.stringify({
          _tag: "Request",
          id: "201",
          tag: "test.slow",
          payload: {},
          headers: [],
        }),
      );
      await waitForObserved(() => server.observedSlowRpc.started === 1);

      const interrupt = JSON.stringify({ _tag: "Interrupt", requestId: "201" });
      connected.socket.send(interrupt);
      connected.socket.send(interrupt);
      await waitForObserved(() => server.observedSlowRpc.finalized === 1);
      await new Promise((resolve) => setTimeout(resolve, 25));

      expect(server.observedSlowRpc).toEqual({
        started: 1,
        completed: 0,
        finalized: 1,
      });
      await expect(ping(connected.socket)).resolves.toBeUndefined();
    } finally {
      await server.close();
    }
  });

  it("accepts a websocket ticket only once while preserving the established socket", async () => {
    const server = await startTestServer();
    try {
      const connected = await connectSession(server);
      await expect(ping(connected.socket)).resolves.toBeUndefined();

      await expect(connect(featureSocketUrl(server, connected.token))).rejects.toMatchObject({
        statusCode: 401,
      });
      await expect(ping(connected.socket)).resolves.toBeUndefined();
    } finally {
      await server.close();
    }
  });

  it("returns retryable 429 at the per-session socket cap without affecting other sessions", async () => {
    const server = await startTestServer();
    try {
      const first = await connectSession(server);
      const saturatedSockets = [first.socket];
      for (let index = 1; index < MAX_AUTHENTICATED_CONNECTIONS_PER_SESSION; index += 1) {
        saturatedSockets.push((await connectExistingSession(server, first.sessionId)).socket);
      }
      const independent = await connectSession(server);

      const rejectedTicket = await Effect.runPromise(
        server.sessions.issueWebSocketToken(first.sessionId),
      );
      await expect(connect(featureSocketUrl(server, rejectedTicket.token))).rejects.toMatchObject({
        statusCode: 429,
        headers: expect.objectContaining({ "retry-after": "1" }),
      });
      await expect(ping(saturatedSockets[0]!)).resolves.toBeUndefined();
      await expect(ping(independent.socket)).resolves.toBeUndefined();

      const released = saturatedSockets.pop()!;
      const close = waitForClose(released);
      released.close();
      await close;
      await new Promise((resolve) => setTimeout(resolve, 25));

      const replacement = await connectExistingSession(server, first.sessionId);
      await expect(ping(replacement.socket)).resolves.toBeUndefined();
    } finally {
      await server.close();
    }
  });

  it("logs out every current-session socket after transport finalization and preserves others", async () => {
    const server = await startTestServer();
    try {
      const revoked = await connectSession(server);
      const revokedSecond = await connectExistingSession(server, revoked.sessionId);
      const survivor = await connectSession(server);
      await expect(ping(revoked.socket)).resolves.toBeUndefined();
      await expect(ping(revokedSecond.socket)).resolves.toBeUndefined();
      await expect(ping(survivor.socket)).resolves.toBeUndefined();
      const revokedClose = waitForClose(revoked.socket);
      const revokedSecondClose = waitForClose(revokedSecond.socket);

      await expect(server.logout(revoked.sessionId)).resolves.toBe(true);
      await Promise.all([revokedClose, revokedSecondClose]);

      expect(revoked.socket.readyState).toBe(WebSocket.CLOSED);
      expect(revokedSecond.socket.readyState).toBe(WebSocket.CLOSED);
      expect(server.transportFinalizers.count).toBeGreaterThanOrEqual(2);
      await expect(ping(revoked.socket)).rejects.toThrow("not open");
      await expect(ping(survivor.socket)).resolves.toBeUndefined();
      await expect(connect(featureSocketUrl(server, revoked.token))).rejects.toThrow("401");
      await expect(connect(featureSocketUrl(server, revokedSecond.token))).rejects.toThrow("401");
    } finally {
      await server.close();
    }
  });

  it("closes an established socket at durable session expiry", async () => {
    const server = await startTestServer();
    try {
      const expiring = await connectSession(server, Duration.seconds(1));
      await expect(ping(expiring.socket)).resolves.toBeUndefined();
      const close = waitForClose(expiring.socket, 3_000);

      await close;

      expect(expiring.socket.readyState).toBe(WebSocket.CLOSED);
      expect(server.transportFinalizers.count).toBeGreaterThanOrEqual(1);
      await expect(connect(featureSocketUrl(server, expiring.token))).rejects.toThrow("401");
    } finally {
      await server.close();
    }
  });
});
