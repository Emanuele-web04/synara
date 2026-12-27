import fs from "node:fs/promises";
import type { IncomingMessage } from "node:http";
import os from "node:os";
import path from "node:path";
import { Duplex } from "node:stream";
import tls from "node:tls";
import { once } from "node:events";
import WebSocket, { WebSocketServer } from "ws";
import { afterEach, describe, expect, it, vi } from "vitest";
import { reportReliabilityIssue } from "../reliability";
import { initializeRemoteTlsIdentity, remoteTlsAnchor, remoteTlsServerName } from "./certificates";
import {
  confirmClientHello,
  connectRemoteTls,
  connectRemoteWebSocket,
  REMOTE_OUTER_PATH,
  RemoteTlsServer,
  type RemoteTlsServerOptions,
} from "./tunnel";

vi.mock("../reliability", () => ({ reportReliabilityIssue: vi.fn() }));

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  vi.mocked(reportReliabilityIssue).mockClear();
});

async function serve(options: Omit<RemoteTlsServerOptions, "identity">) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "synara-tunnel-admission-"));
  cleanups.push(() => fs.rm(directory, { recursive: true, force: true }));
  const identity = await initializeRemoteTlsIdentity(
    path.join(directory, "identity.json"),
    "admission-fixture",
  );
  const tunnel = new RemoteTlsServer({ identity, ...options });
  cleanups.push(() => tunnel.close());
  const listener = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  confirmClientHello(listener);
  listener.on("connection", (socket, request) =>
    tunnel.accept(socket, { via: "direct" }, request.headers),
  );
  cleanups.push(async () => {
    for (const socket of listener.clients) socket.terminate();
    await new Promise<void>((resolve) => listener.close(() => resolve()));
  });
  await once(listener, "listening");
  const address = listener.address();
  if (!address || typeof address === "string") throw new Error("Expected TCP");
  const open = (headers: Record<string, string> = {}) => {
    const outer = new WebSocket(`ws://127.0.0.1:${address.port}${REMOTE_OUTER_PATH}`, { headers });
    cleanups.push(() => outer.terminate());
    return outer;
  };
  return { anchor: remoteTlsAnchor(identity), open };
}

async function dial(admit: () => Promise<boolean>) {
  const accept = vi.fn((socket: WebSocket) => socket.close());
  const { anchor, open } = await serve({ accept, admit });
  const outer = open();
  await once(outer, "open");
  return { accept, inner: connectRemoteWebSocket(outer, anchor) };
}

it.each([
  ["refuses", async () => false],
  ["fails", async () => Promise.reject(new Error("authorization check failed"))],
])("counts an inner upgrade whose admission %s", async (_name, admit) => {
  const { accept, inner } = await dial(admit);
  await expect(inner).rejects.toThrow();
  expect(accept).not.toHaveBeenCalled();
  expect(reportReliabilityIssue).toHaveBeenCalledExactlyOnceWith("remote.admission_refused");
});

it("does not count an admitted inner upgrade", async () => {
  const { accept, inner } = await dial(async () => true);
  (await inner).terminate();
  expect(accept).toHaveBeenCalledOnce();
  expect(reportReliabilityIssue).not.toHaveBeenCalled();
});

const maskedFrame = (text: string) =>
  Buffer.concat([Buffer.from([0x81, 0x80 | text.length, 0, 0, 0, 0]), Buffer.from(text)]);

it("delivers frames sent right behind the inner upgrade request, once the peer is admitted", async () => {
  let admit!: (admitted: boolean) => void;
  const admitted = new Promise<boolean>((resolve) => (admit = resolve));
  const received: string[] = [];
  const { anchor, open } = await serve({
    admit: () => admitted,
    accept: (socket) => void socket.on("message", (data) => received.push(data.toString())),
  });
  const outer = open();
  await once(outer, "open");
  const secure = await connectRemoteTls(outer, anchor);
  const upgrade = [
    "GET /v2/rpc HTTP/1.1",
    "Host: host-pipelined.synara.invalid",
    "Connection: Upgrade",
    "Upgrade: websocket",
    "Sec-WebSocket-Version: 13",
    "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==",
  ].join("\r\n");
  secure.write(Buffer.concat([Buffer.from(`${upgrade}\r\n\r\n`), maskedFrame("authorize")]));
  secure.write(maskedFrame("subscribe"));
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(received).toEqual([]);

  admit(true);
  await vi.waitFor(() => expect(received).toEqual(["authorize", "subscribe"]));
});

describe("a ClientHello carried in the outer upgrade request", () => {
  async function hello() {
    const { anchor, open } = await serve({ accept: (socket) => socket.close() });
    const toHost: Buffer[] = [];
    const wire = new Duplex({
      read() {},
      write(chunk: Buffer, _encoding, callback) {
        toHost.push(chunk);
        callback();
      },
    });
    const secure = tls.connect({
      socket: wire,
      ca: anchor.rootCertificate,
      servername: remoteTlsServerName(anchor.environmentId),
      minVersion: "TLSv1.3",
    });
    secure.on("error", () => {});
    cleanups.push(() => void secure.destroy());
    await vi.waitFor(() => expect(toHost).not.toHaveLength(0));
    return { open, toHost, wire, secure, clientHello: Buffer.concat(toHost.splice(0)) };
  }

  it.each([
    ["with the confirmed header as the only copy", false],
    ["and its repeat in the first frames is ignored", true],
  ])("is answered before any frame, %s", async (_case, repeated) => {
    const { open, toHost, wire, secure, clientHello } = await hello();
    const outer = open({ "x-synara-client-hello": clientHello.toString("base64url") });
    outer.on("message", (data: Buffer) => wire.push(data));
    const answered = once(outer, "message");
    const [response101] = (await once(outer, "upgrade")) as [IncomingMessage];
    expect(response101.headers["x-synara-client-hello"]).toBe("accepted");
    await answered;
    if (repeated) {
      outer.send(clientHello.subarray(0, 100));
      outer.send(clientHello.subarray(100));
    }
    if (!secure.authorized) await once(secure, "secureConnect");
    expect(secure.authorized).toBe(true);
    for (const chunk of toHost) outer.send(chunk);
    secure.write("GET /v2/unknown HTTP/1.1\r\nHost: host.invalid\r\n\r\n");
    await vi.waitFor(() => expect(toHost.length).toBeGreaterThan(1));
    outer.send(toHost.at(-1)!);
    const [response] = (await once(secure, "data")) as [Buffer];
    expect(response.toString()).toContain("404");
  });

  it.each([
    ["another ClientHello", 1],
    ["not TLS", 0],
  ])("ends the connection when the first frame is %s", async (_case, start) => {
    const { open, clientHello } = await hello();
    const outer = open({ "x-synara-client-hello": clientHello.toString("base64url") });
    await once(outer, "message");
    outer.send(Buffer.concat([clientHello.subarray(0, start), Buffer.alloc(100)]));
    await once(outer, "close");
  });

  it.each([["not base64url!"], ["a".repeat(4097)]])(
    "is ignored when it cannot be one",
    async (header) => {
      const { anchor, open } = await serve({ accept: (socket) => socket.close() });
      const outer = open({ "x-synara-client-hello": header });
      const opened = once(outer, "open");
      const [response] = (await once(outer, "upgrade")) as [IncomingMessage];
      expect(response.headers).not.toHaveProperty("x-synara-client-hello");
      await opened;
      (await connectRemoteWebSocket(outer, anchor)).terminate();
    },
  );
});

it("negotiates permessage-deflate with no-context-takeover and stays compatible with uncompressed clients", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "synara-tunnel-deflate-"));
  cleanups.push(() => fs.rm(directory, { recursive: true, force: true }));
  const identity = await initializeRemoteTlsIdentity(
    path.join(directory, "identity.json"),
    "deflate-fixture",
  );
  const payload = JSON.stringify({
    kind: "snapshot",
    items: Array.from({ length: 400 }, (_, i) => ({
      id: `item-${i}`,
      text: "Repeated snapshot payload content for compression verification.",
    })),
  });
  const tunnel = new RemoteTlsServer({
    identity,
    accept: (socket) => {
      socket.on("message", () => socket.send(payload));
    },
  });
  cleanups.push(() => tunnel.close());
  const listener = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  listener.on("connection", (socket) => tunnel.accept(socket));
  cleanups.push(async () => {
    for (const socket of listener.clients) socket.terminate();
    await new Promise<void>((resolve) => listener.close(() => resolve()));
  });
  await once(listener, "listening");
  const address = listener.address();
  if (!address || typeof address === "string") throw new Error("Expected TCP");

  const runClient = async (deflate: boolean) => {
    const outer = new WebSocket(`ws://127.0.0.1:${address.port}`);
    cleanups.push(() => outer.terminate());
    await once(outer, "open");
    let outerWireBytes = 0;
    outer.on("message", (chunk: WebSocket.RawData) => {
      outerWireBytes += Buffer.isBuffer(chunk) ? chunk.length : Buffer.byteLength(String(chunk));
    });
    const secure = await connectRemoteTls(outer, remoteTlsAnchor(identity));
    const inner = new WebSocket(`ws://host-deflate-fixture.synara.invalid/v2/rpc`, {
      createConnection: () => secure,
      perMessageDeflate: deflate
        ? { clientNoContextTakeover: true, serverNoContextTakeover: true }
        : false,
    });
    cleanups.push(() => inner.terminate());
    let negotiatedHeader = "";
    inner.on("upgrade", (res) => {
      negotiatedHeader = String(res.headers["sec-websocket-extensions"] ?? "");
    });
    await once(inner, "open");
    outerWireBytes = 0;
    const receivedPromise = once(inner, "message");
    inner.send("get");
    const [received] = await receivedPromise;
    const text = Buffer.isBuffer(received) ? received.toString("utf8") : String(received);
    inner.close();
    return { negotiatedHeader, text, outerWireBytes };
  };

  const compressed = await runClient(true);
  expect(compressed.negotiatedHeader).toContain("permessage-deflate");
  expect(compressed.negotiatedHeader).toContain("server_no_context_takeover");
  expect(compressed.text).toBe(payload);

  const uncompressed = await runClient(false);
  expect(uncompressed.negotiatedHeader).toBe("");
  expect(uncompressed.text).toBe(payload);

  expect(compressed.outerWireBytes).toBeLessThan(uncompressed.outerWireBytes / 5);
});

it("compresses paired-computer connectRemoteWebSocket streaming deltas with context takeover", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "synara-tunnel-paired-deflate-"));
  cleanups.push(() => fs.rm(directory, { recursive: true, force: true }));
  const identity = await initializeRemoteTlsIdentity(
    path.join(directory, "identity.json"),
    "paired-deflate-fixture",
  );
  const deltas = Array.from({ length: 40 }, (_, i) =>
    JSON.stringify({
      _tag: "Chunk",
      requestId: "10",
      values: [
        {
          kind: "event",
          event: {
            sequence: 1000 + i,
            eventId: `evt-delta-${i}`,
            aggregateKind: "thread",
            aggregateId: "thread-0001-a1b2c3d4",
            occurredAt: "2026-12-15T12:00:00.000Z",
            type: "thread.message-sent",
            payload: {
              threadId: "thread-0001-a1b2c3d4",
              messageId: "msg-live-001",
              role: "assistant",
              text: `Streaming token batch ${i} across remote tunnel.`,
              streaming: true,
            },
          },
        },
      ],
    }),
  );
  const rawTotalBytes = deltas.reduce((sum, frame) => sum + Buffer.byteLength(frame), 0);
  const tunnel = new RemoteTlsServer({
    identity,
    accept: (socket) => {
      socket.on("message", () => {
        for (const frame of deltas) socket.send(frame);
      });
    },
  });
  cleanups.push(() => tunnel.close());
  const listener = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  listener.on("connection", (socket) => tunnel.accept(socket));
  cleanups.push(async () => {
    for (const socket of listener.clients) socket.terminate();
    await new Promise<void>((resolve) => listener.close(() => resolve()));
  });
  await once(listener, "listening");
  const address = listener.address();
  if (!address || typeof address === "string") throw new Error("Expected TCP");

  const outer = new WebSocket(`ws://127.0.0.1:${address.port}`);
  cleanups.push(() => outer.terminate());
  await once(outer, "open");
  let outerWireBytes = 0;
  outer.on("message", (chunk: WebSocket.RawData) => {
    outerWireBytes += Buffer.isBuffer(chunk) ? chunk.length : Buffer.byteLength(String(chunk));
  });
  const inner = await connectRemoteWebSocket(outer, remoteTlsAnchor(identity));
  cleanups.push(() => inner.terminate());
  outerWireBytes = 0;

  const received: string[] = [];
  const allReceived = new Promise<void>((resolve) => {
    inner.on("message", (chunk: WebSocket.RawData) => {
      received.push(Buffer.isBuffer(chunk) ? chunk.toString("utf8") : String(chunk));
      if (received.length === deltas.length) resolve();
    });
  });
  inner.send("start");
  await allReceived;

  expect(received).toEqual(deltas);
  expect(outerWireBytes).toBeLessThan(rawTotalBytes * 0.4);
});

it("frees the slot of a peer that stops answering pings and keeps one that answers", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "synara-tunnel-heartbeat-"));
  cleanups.push(() => fs.rm(directory, { recursive: true, force: true }));
  const identity = await initializeRemoteTlsIdentity(
    path.join(directory, "identity.json"),
    "heartbeat-fixture",
  );
  const tunnel = new RemoteTlsServer({
    identity,
    accept: () => {},
    heartbeatIntervalMs: 20,
    maxConnections: 1,
  });
  cleanups.push(() => tunnel.close());
  const listener = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  listener.on("connection", (socket) => tunnel.accept(socket));
  cleanups.push(async () => {
    for (const socket of listener.clients) socket.terminate();
    await new Promise<void>((resolve) => listener.close(() => resolve()));
  });
  await once(listener, "listening");
  const address = listener.address();
  if (!address || typeof address === "string") throw new Error("Expected TCP");

  const open = async (autoPong: boolean) => {
    const outer = new WebSocket(`ws://127.0.0.1:${address.port}`);
    cleanups.push(() => outer.terminate());
    await once(outer, "open");
    const secure = await connectRemoteTls(outer, remoteTlsAnchor(identity));
    const inner = new WebSocket(`ws://host-heartbeat-fixture.synara.invalid/v2/rpc`, {
      createConnection: () => secure,
      perMessageDeflate: false,
      autoPong,
    });
    cleanups.push(() => inner.terminate());
    inner.on("error", () => {});
    await once(inner, "open");
    return { outer, inner };
  };

  const silent = await open(false);
  expect(tunnel.connectionCount).toBe(1);
  await vi.waitFor(
    () => {
      expect(silent.inner.readyState).toBe(WebSocket.CLOSED);
      expect(tunnel.connectionCount).toBe(0);
    },
    { timeout: 2_000 },
  );

  const live = await open(true);
  let pings = 0;
  live.inner.on("ping", () => (pings += 1));
  await vi.waitFor(() => expect(pings).toBeGreaterThanOrEqual(4), { timeout: 2_000 });
  expect(live.inner.readyState).toBe(WebSocket.OPEN);
  expect(tunnel.connectionCount).toBe(1);
});
