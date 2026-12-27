import { constants } from "node:crypto";
import http from "node:http";
import tls from "node:tls";
import { Duplex, Transform, Writable } from "node:stream";
import WebSocket, { createWebSocketStream, WebSocketServer } from "ws";
import { MAX_RELAY_RESPONSE_BYTES } from "../relaySocket";
import { reportReliabilityIssue } from "../reliability";
import {
  remoteTlsAnchor,
  remoteTlsServerName,
  validateRemoteTlsAnchor,
  type RemoteTlsAnchor,
  type RemoteTlsIdentity,
} from "./certificates";

export const REMOTE_OUTER_PATH = "/ws/host/v2";
export const REMOTE_INNER_RPC_PATH = "/v2/rpc";
export const REMOTE_INNER_PAIRING_PATH = "/v2/pairing";
export const REMOTE_HANDSHAKE_TIMEOUT_MS = 15_000;
/** Abandoned phone sessions hold maxConnections slots; ping each inner socket inside TLS and close after two missed pongs. */
export const REMOTE_HEARTBEAT_INTERVAL_MS = 30_000;
const REMOTE_HEARTBEAT_MISSES = 2;
const MAX_MESSAGE_BYTES = 2 * 1024 * 1024;
const STREAM_HIGH_WATER_BYTES = 64 * 1024;
const CLIENT_HELLO_HEADER = "x-synara-client-hello";
const MAX_CLIENT_HELLO_CHARS = 4096;
const TLS_HANDSHAKE_RECORD = 22;

/** The inner ClientHello a phone copied into its outer upgrade request, so the reply leaves with the 101. */
function clientHelloFrom(headers: http.IncomingHttpHeaders): Buffer | undefined {
  const value = headers[CLIENT_HELLO_HEADER];
  return typeof value === "string" &&
    value.length <= MAX_CLIENT_HELLO_CHARS &&
    /^[\w-]+$/.test(value)
    ? Buffer.from(value, "base64url")
    : undefined;
}

/** Tells the phone in the 101 that its ClientHello header is in use, so it does not send the same bytes as a frame. */
export function confirmClientHello(outer: WebSocketServer): void {
  outer.on("headers", (headers, request) => {
    if (request.url === REMOTE_OUTER_PATH && clientHelloFrom(request.headers))
      headers.push(`${CLIENT_HELLO_HEADER}: accepted`);
  });
}

/** Yields `clientHello` at once, then drops its copy, which phones send when the confirmation does not reach them. */
function startingWith(clientHello: Buffer): Transform {
  let repeated = clientHello;
  const stream = new Transform({
    highWaterMark: STREAM_HIGH_WATER_BYTES,
    transform(chunk: Buffer, _encoding, callback) {
      if (repeated.length === clientHello.length && chunk[0] !== TLS_HANDSHAKE_RECORD)
        repeated = Buffer.alloc(0);
      const expected = repeated.subarray(0, chunk.length);
      repeated = repeated.subarray(expected.length);
      if (chunk.subarray(0, expected.length).equals(expected))
        callback(null, chunk.subarray(expected.length));
      else callback(new Error("The first record does not repeat the ClientHello header"));
    },
  });
  stream.push(clientHello);
  return stream;
}

function ciphertextStream(outer: WebSocket, clientHello?: Buffer): Duplex {
  // Ciphertext frames are binary, never UTF-8, even before TLS starts; ws pauses its socket when the Duplex readable queue fills.
  const onMessage = (_data: unknown, binary: boolean) => {
    if (!binary) outer.terminate();
  };
  outer.prependListener("message", onMessage);
  outer.once("close", () => outer.off("message", onMessage));
  const stream = createWebSocketStream(outer, { highWaterMark: STREAM_HIGH_WATER_BYTES });
  stream.on("error", () => outer.terminate());
  // TLS can aggregate a write burst into one ciphertext buffer; bound each frame without lifting the receive limit.
  const writer = new Writable({
    highWaterMark: STREAM_HIGH_WATER_BYTES,
    write(chunk: Buffer, _encoding, callback) {
      let offset = 0;
      const next = (error?: Error | null) => {
        if (error || offset >= chunk.length) {
          callback(error);
          return;
        }
        const end = Math.min(chunk.length, offset + STREAM_HIGH_WATER_BYTES);
        const part = chunk.subarray(offset, end);
        offset = end;
        stream.write(part, next);
      };
      next();
    },
    final(callback) {
      stream.end(callback);
    },
    destroy(error, callback) {
      stream.destroy(error ?? undefined);
      callback(error);
    },
  });
  const readable = clientHello ? stream.pipe(startingWith(clientHello)) : stream;
  return Duplex.from({ readable, writable: writer });
}

export interface RemoteIngressContext {
  readonly via: "direct" | "relay" | "cloudflare" | "ssh-forward";
}
const DIRECT_INGRESS: RemoteIngressContext = { via: "direct" };

export interface RemoteTlsServerOptions {
  readonly identity: RemoteTlsIdentity;
  readonly accept: (
    socket: WebSocket,
    path: string,
    context: RemoteIngressContext,
  ) => void | Promise<void>;
  readonly admit?: (path: string, context: RemoteIngressContext) => Promise<boolean>;
  readonly onOuterAccept?: (context: RemoteIngressContext) => void;
  readonly upgradeHeaders?: (path: string) => ReadonlyArray<string>;
  readonly request?: (
    request: http.IncomingMessage,
    response: http.ServerResponse,
    context: RemoteIngressContext,
  ) => void;
  readonly handshakeTimeoutMs?: number;
  readonly maxConnections?: number;
  readonly heartbeatIntervalMs?: number;
}

function keepAlive(inner: WebSocket, intervalMs: number): void {
  let unanswered = 0;
  inner.on("pong", () => {
    unanswered = 0;
  });
  const timer = setInterval(() => {
    if (inner.readyState !== WebSocket.OPEN) return;
    if (unanswered >= REMOTE_HEARTBEAT_MISSES) {
      inner.terminate();
      return;
    }
    unanswered += 1;
    inner.ping();
  }, intervalMs);
  timer.unref();
  inner.once("close", () => clearInterval(timer));
}

function serverContext(identity: RemoteTlsIdentity): tls.SecureContext {
  return tls.createSecureContext({
    key: identity.leafPrivateKey,
    cert: identity.leafCertificate,
    minVersion: "TLSv1.3",
    maxVersion: "TLSv1.3",
    // Nobody resumes these sessions. OpenSSL still sends two TLS 1.3 tickets, but 350 bytes smaller in all.
    secureOptions: constants.SSL_OP_NO_TICKET,
  });
}

export class RemoteTlsServer {
  readonly #http = http.createServer();
  readonly #ws = new WebSocketServer({
    noServer: true,
    maxPayload: MAX_MESSAGE_BYTES,
    // Context takeover is affordable because maxConnections (32) bounds it, and it compresses small repetitive frames.
    perMessageDeflate: true,
  });
  #secureContext: tls.SecureContext;
  readonly #contexts = new WeakMap<Duplex, RemoteIngressContext>();
  readonly #connections = new Map<WebSocket, Duplex>();
  readonly #options: RemoteTlsServerOptions;
  #closed = false;

  constructor(options: RemoteTlsServerOptions) {
    this.#options = options;
    this.#secureContext = serverContext(options.identity);
    if (options.upgradeHeaders) {
      this.#ws.on("headers", (headers, request) => {
        const extra = options.upgradeHeaders?.(request.url ?? "");
        if (extra && extra.length > 0) headers.push(...extra);
      });
    }
    this.#http.headersTimeout = options.handshakeTimeoutMs ?? REMOTE_HANDSHAKE_TIMEOUT_MS;
    this.#http.requestTimeout = 30_000;
    this.#http.keepAliveTimeout = 5_000;
    this.#http.maxHeadersCount = 32;
    this.#http.on("clientError", (_error, socket) => socket.destroy());
    this.#http.on("request", (request, response) => {
      if (options.request)
        options.request(request, response, this.#contexts.get(request.socket) ?? DIRECT_INGRESS);
      else {
        response.writeHead(404);
        response.end();
      }
    });
    this.#http.on("upgrade", (request, socket, head) => {
      if (request.url !== REMOTE_INNER_RPC_PATH && request.url !== REMOTE_INNER_PAIRING_PATH) {
        socket.destroy();
        return;
      }
      const context = this.#contexts.get(request.socket) ?? DIRECT_INGRESS;
      const upgrade = () =>
        this.#ws.handleUpgrade(request, socket, head, (inner) => {
          inner.on("error", () => inner.terminate());
          keepAlive(inner, options.heartbeatIntervalMs ?? REMOTE_HEARTBEAT_INTERVAL_MS);
          try {
            Promise.resolve(options.accept(inner, request.url!, context)).catch(() =>
              inner.terminate(),
            );
          } catch {
            inner.terminate();
          }
        });
      if (!options.admit) {
        upgrade();
        return;
      }
      const refuse = () => {
        if (!this.#closed) reportReliabilityIssue("remote.admission_refused");
        socket.destroy();
      };
      void options.admit(request.url, context).then((admitted) => {
        if (!admitted) refuse();
        else if (!socket.destroyed && !this.#closed) upgrade();
        else socket.destroy();
      }, refuse);
    });
  }

  get connectionCount(): number {
    return this.#connections.size;
  }

  accept(
    outer: WebSocket,
    context: RemoteIngressContext = DIRECT_INGRESS,
    headers: http.IncomingHttpHeaders = {},
  ): void {
    if (this.#closed || this.#connections.size >= (this.#options.maxConnections ?? 32)) {
      outer.on("error", () => {
        reportReliabilityIssue("remote.tunnel_socket_error");
        outer.terminate();
      });
      outer.close(1013, "Remote connection limit reached");
      return;
    }
    this.#options.onOuterAccept?.(context);
    // Reuse one cached SecureContext to avoid re-parsing PEM and allocating an SSL_CTX on every remote handshake.
    const stream = ciphertextStream(outer, clientHelloFrom(headers));
    const socket = new tls.TLSSocket(stream, {
      isServer: true,
      secureContext: this.#secureContext,
    });
    const handshakeTimeoutMs = this.#options.handshakeTimeoutMs ?? REMOTE_HANDSHAKE_TIMEOUT_MS;
    const handshakeTimer = setTimeout(() => socket.destroy(), handshakeTimeoutMs);
    handshakeTimer.unref();
    socket.once("secure", () => {
      clearTimeout(handshakeTimer);
      this.#contexts.set(socket, context);
      this.#http.emit("connection", socket);
    });
    socket.on("error", () => {
      clearTimeout(handshakeTimer);
      socket.destroy();
    });
    this.#connections.set(outer, stream);
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      clearTimeout(handshakeTimer);
      this.#connections.delete(outer);
      socket.destroy();
      stream.destroy();
      outer.terminate();
    };
    outer.once("close", release);
    stream.once("close", release);
    socket.once("close", release);
  }

  renew(identity: RemoteTlsIdentity): void {
    if (
      remoteTlsAnchor(identity).rootFingerprint !==
      remoteTlsAnchor(this.#options.identity).rootFingerprint
    ) {
      throw new Error("Root replacement requires local re-pair");
    }
    this.#secureContext = serverContext(identity);
  }

  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    for (const [outer, stream] of this.#connections) {
      stream.destroy();
      outer.terminate();
    }
    this.#connections.clear();
    for (const inner of this.#ws.clients) inner.terminate();
    this.#ws.close();
    this.#http.closeAllConnections();
    this.#http.close();
  }
}

export function connectRemoteTls(
  outer: WebSocket,
  anchor: RemoteTlsAnchor,
  signal?: AbortSignal,
  timeoutMs = REMOTE_HANDSHAKE_TIMEOUT_MS,
): Promise<tls.TLSSocket> {
  return new Promise((resolve, reject) => {
    try {
      validateRemoteTlsAnchor(anchor);
    } catch (error) {
      outer.terminate();
      reject(error);
      return;
    }
    const stream = ciphertextStream(outer);
    const socket = tls.connect({
      socket: stream,
      ca: anchor.rootCertificate,
      servername: remoteTlsServerName(anchor.environmentId),
      rejectUnauthorized: true,
      minVersion: "TLSv1.3",
      maxVersion: "TLSv1.3",
    });
    let settled = false;
    const timer = setTimeout(() => fail(new Error("Remote TLS handshake timed out")), timeoutMs);
    const cleanup = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    };
    const fail = (error: Error) => {
      cleanup();
      socket.destroy();
      stream.destroy();
      outer.terminate();
      if (!settled) {
        settled = true;
        reject(error);
      }
    };
    const onAbort = () => fail(new Error("Remote TLS connection aborted"));
    socket.on("error", fail);
    socket.once("close", () => fail(new Error("Remote TLS connection closed")));
    socket.once("secureConnect", () => {
      cleanup();
      settled = true;
      resolve(socket);
    });
    signal?.addEventListener("abort", onAbort, { once: true });
    if (signal?.aborted) onAbort();
  });
}

export async function connectRemoteWebSocket(
  outer: WebSocket,
  anchor: RemoteTlsAnchor,
  path = REMOTE_INNER_RPC_PATH,
  signal?: AbortSignal,
): Promise<WebSocket> {
  const secure = await connectRemoteTls(outer, anchor, signal);
  return new Promise((resolve, reject) => {
    const inner = new WebSocket(`ws://${remoteTlsServerName(anchor.environmentId)}${path}`, {
      createConnection: () => secure,
      handshakeTimeout: REMOTE_HANDSHAKE_TIMEOUT_MS,
      maxPayload: MAX_RELAY_RESPONSE_BYTES,
      perMessageDeflate: true,
    });
    const abort = () => {
      inner.terminate();
      secure.destroy();
    };
    const finish = () => signal?.removeEventListener("abort", abort);
    inner.once("open", () => {
      finish();
      resolve(inner);
    });
    inner.on("error", (error) => {
      finish();
      secure.destroy();
      outer.terminate();
      reject(error);
    });
    inner.once("close", () => {
      finish();
      secure.destroy();
      outer.terminate();
      reject(new Error("Remote inner WebSocket closed during upgrade"));
    });
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) abort();
  });
}
