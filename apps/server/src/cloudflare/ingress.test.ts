import { afterEach, expect, it, vi } from "vitest";
import WebSocket from "ws";
import { once } from "node:events";
import http from "node:http";
import { Worker } from "node:worker_threads";
import { startCloudflareIngress } from "./ingress";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { initializeRemoteTlsIdentity, remoteTlsAnchor } from "../remoteTransport/certificates";
import { connectRemoteWebSocket, RemoteTlsServer } from "../remoteTransport/tunnel";
import { reportReliabilityIssue } from "../reliability";

vi.mock("../reliability", () => ({ reportReliabilityIssue: vi.fn() }));
const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of cleanups.splice(0)) await close();
  vi.mocked(reportReliabilityIssue).mockClear();
});

function probe(port: number, path: string, headers: Record<string, string>): Promise<number> {
  return new Promise((resolve, reject) => {
    http
      .get(
        { host: "127.0.0.1", port, path, headers, signal: AbortSignal.timeout(5_000) },
        (response) => {
          response.resume();
          resolve(response.statusCode!);
        },
      )
      .on("error", reject);
  });
}

it("denies unknown hosts, admin paths and spoofed forwarded headers on the dedicated listener", async () => {
  let ready = true;
  const accept = vi.fn((socket: WebSocket) => socket.close());
  const ingress = await startCloudflareIngress(
    { accept } as unknown as RemoteTlsServer,
    () => ready,
  );
  cleanups.push(ingress.close);
  ingress.setHostname("assigned.example.test");
  const headers = {
    host: "assigned.example.test",
    "x-forwarded-for": "127.0.0.1",
    "x-forwarded-host": "localhost",
  };
  expect(await probe(ingress.port, "/health", headers)).toBe(200);
  for (const route of [
    "/",
    "/ws",
    "/api/server",
    "/api/remote/resource",
    "/health?admin=true",
    "/ws/host/v2?token=anything",
  ]) {
    expect(await probe(ingress.port, route, headers)).toBe(404);
  }
  expect(
    await probe(ingress.port, "/health", {
      host: "wrong.example.test",
      "x-forwarded-host": "assigned.example.test",
    }),
  ).toBe(404);
  const socket = new WebSocket(`ws://127.0.0.1:${ingress.port}/ws/host/v2`, {
    headers: { ...headers, "x-synara-client-hello": "FgMB" },
  });
  const upgraded = once(socket, "upgrade");
  await new Promise<void>((resolve, reject) => {
    socket.on("error", reject);
    socket.on("close", () => resolve());
  });
  expect((await upgraded)[0].headers["x-synara-client-hello"]).toBe("accepted");
  expect(accept).toHaveBeenCalledWith(
    expect.anything(),
    { via: "cloudflare" },
    expect.objectContaining({ host: "assigned.example.test", "x-synara-client-hello": "FgMB" }),
  );
  ready = false;
  expect(await probe(ingress.port, "/health", headers)).toBe(404);
});

function upgradeStatus(port: number, host: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(`ws://127.0.0.1:${port}/ws/host/v2`, { headers: { host } });
    socket.on("unexpected-response", (_request, response) => {
      resolve(response.statusCode!);
      socket.terminate();
    });
    socket.on("open", () => reject(new Error("A refused stream was upgraded")));
    socket.on("error", () => {});
  });
}

it("counts refused streams addressed to this host but not stray probes", async () => {
  const accept = vi.fn();
  const ingress = await startCloudflareIngress(
    { accept } as unknown as RemoteTlsServer,
    () => false,
  );
  cleanups.push(ingress.close);
  ingress.setHostname("assigned.example.test");
  expect(await upgradeStatus(ingress.port, "wrong.example.test")).toBe(404);
  expect(reportReliabilityIssue).not.toHaveBeenCalled();
  expect(await upgradeStatus(ingress.port, "assigned.example.test")).toBe(404);
  expect(reportReliabilityIssue).toHaveBeenCalledExactlyOnceWith("remote.admission_refused");
  expect(accept).not.toHaveBeenCalled();
});

it("overlaps a deferrable account check with the tunnel handshake, never with admission", async () => {
  const host = "assigned.example.test";
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "synara-ingress-overlap-"));
  cleanups.push(() => fs.rm(directory, { recursive: true, force: true }));
  const identity = await initializeRemoteTlsIdentity(path.join(directory, "id.json"), "overlap");
  let finishCheck!: (admitted: boolean) => void;
  const check = new Promise<boolean>((resolve) => (finishCheck = resolve));
  let deferrable = true;
  const accept = vi.fn();
  const tunnel = new RemoteTlsServer({ identity, accept, admit: () => check });
  const ingress = await startCloudflareIngress(
    tunnel,
    () => false,
    () => check.then(() => {}),
    () => deferrable,
  );
  cleanups.push(async () => tunnel.close(), ingress.close);
  ingress.setHostname(host);
  const outer = new WebSocket(`ws://127.0.0.1:${ingress.port}/ws/host/v2`, { headers: { host } });
  await once(outer, "open");
  const inner = connectRemoteWebSocket(outer, remoteTlsAnchor(identity));
  deferrable = false;
  const refused = upgradeStatus(ingress.port, host);
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect(accept).not.toHaveBeenCalled();

  finishCheck(false);
  await expect(inner).rejects.toThrow();
  expect(await refused).toBe(404);
  expect(accept).not.toHaveBeenCalled();
});

it("keeps serving after a peer resets during a paused lease upgrade", async () => {
  const state = new Int32Array(new SharedArrayBuffer(4));
  const host = "assigned.example.test";
  let ready = false;
  let peerReset = false;
  const accept = vi.fn();
  const ingress = await startCloudflareIngress({ accept } as unknown as RemoteTlsServer, () => {
    if (ready) return true;
    Atomics.store(state, 0, 1);
    Atomics.notify(state, 0);
    peerReset = Atomics.wait(state, 0, 1, 5_000) !== "timed-out";
    return false;
  });
  cleanups.push(ingress.close);
  ingress.setHostname(host);
  const request = [
    "GET /ws/host/v2 HTTP/1.1",
    `Host: ${host}`,
    "Connection: Upgrade",
    "Upgrade: websocket",
    "Sec-WebSocket-Version: 13",
    "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==",
    "",
    "",
  ].join("\r\n");

  const peer = new Worker(
    `
      const { createConnection } = require("node:net");
      const { workerData: { port, request, state } } = require("node:worker_threads");
      const socket = createConnection({ host: "127.0.0.1", port });
      socket.once("connect", () => {
        socket.write(request);
        if (Atomics.wait(state, 0, 0, 5000) === "timed-out") {
          throw new Error("Ingress did not receive the upgrade");
        }
        socket.resetAndDestroy();
      });
      socket.once("close", () => {
        Atomics.store(state, 0, 2);
        Atomics.notify(state, 0);
      });
    `,
    { eval: true, workerData: { port: ingress.port, request, state } },
  );
  try {
    const [exitCode] = await once(peer, "exit");
    expect(exitCode).toBe(0);
    expect(peerReset).toBe(true);
    expect(accept).not.toHaveBeenCalled();

    ready = true;
    expect(await probe(ingress.port, "/health", { host })).toBe(200);
  } finally {
    await peer.terminate();
  }
});
