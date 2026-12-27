import { controllerProtocol } from "../hostConnections/dialer";
import { createHash, randomUUID } from "node:crypto";
import { EventEmitter, once } from "node:events";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import {
  DPOP_JWT_TYP,
  GRANT_JWT_TYP,
  HOST_CONNECT_SCOPE,
  MINT_REQUEST_JWT_TYP,
  SESSION_CREDENTIAL_JWT_TYP,
  SYNARA_DEVICE_ISSUER,
  SYNARA_RELAY_AUDIENCE,
  SYNARA_SESSION_AUDIENCE,
  type ApiJwks,
  type WsBootstrapNegotiateResult,
} from "@synara/contracts";
import {
  calculateJwkThumbprint,
  exportJWK,
  generateKeyPair,
  importPKCS8,
  SignJWT,
  type JWK,
} from "jose";
import { afterEach, describe, expect, it, vi } from "vitest";
import WebSocket, { WebSocketServer, type RawData } from "ws";

import { HostAuthorizationUnavailableError, HostMintService } from "../hostAuth";
import { generateAndPersistHostIdentity, type HostIdentity } from "../hostIdentity";
import type { RelaySocket } from "../relaySocket";
import { RemoteConnectionGateway } from "./gateway";
import { RemoteSessionRegistry } from "./sessionRegistry";

const HTU = "synara://remote/session";
const API_ISSUER = "https://accounts.example.test";
const HOST_ID = "2f1f9dd7-56a5-45cf-b847-12e6658f3720";

class TestSocket extends EventEmitter implements RelaySocket {
  readyState: number = WebSocket.OPEN;
  readonly sent: string[] = [];
  readonly closes: Array<{ code: number; reason: string }> = [];

  send(data: string | Uint8Array): void {
    this.sent.push(data.toString());
  }

  close(code = 1000, reason = ""): void {
    if (this.readyState === WebSocket.CLOSED) return;
    this.readyState = WebSocket.CLOSED;
    this.closes.push({ code, reason });
    this.emit("close", code, Buffer.from(reason));
  }

  receive(frame: object): void {
    this.emit("message", Buffer.from(JSON.stringify(frame)) as RawData, false);
  }

  frames(type: string): Array<Record<string, unknown>> {
    return this.sent
      .map((raw) => JSON.parse(raw) as Record<string, unknown>)
      .filter((frame) => frame.type === type);
  }
}

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((directory) => fs.rm(directory, { recursive: true, force: true })),
  );
});

async function hostIdentity(label: string): Promise<HostIdentity> {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), `synara-gateway-${label}-`));
  temporaryDirectories.push(directory);
  return generateAndPersistHostIdentity(path.join(directory, "host.json"));
}

async function devicePeer(identity: HostIdentity, environmentId: string, userId: string) {
  const device = await generateKeyPair("EdDSA", { extractable: true });
  const publicJwk = await exportJWK(device.publicKey);
  const deviceJkt = await calculateJwkThumbprint(publicJwk, "sha256");
  const now = Math.floor(Date.now() / 1_000);
  const credential = await new SignJWT({
    cnf: { jkt: deviceJkt },
    trustGeneration: 1,
    keyGeneration: 1,
    scope: [HOST_CONNECT_SCOPE],
  })
    .setProtectedHeader({ alg: "EdDSA", typ: SESSION_CREDENTIAL_JWT_TYP })
    .setIssuer(`synara-host:${environmentId}`)
    .setSubject(userId)
    .setAudience(SYNARA_SESSION_AUDIENCE)
    .setIssuedAt(now)
    .setExpirationTime(now + 3_600)
    .setJti(randomUUID())
    .sign(await importPKCS8(identity.privateKeyPem, "EdDSA"));
  const dpop = async () =>
    new SignJWT({
      htu: HTU,
      htm: "CONNECT",
      ath: createHash("sha256").update(credential).digest("base64url"),
    })
      .setProtectedHeader({ alg: "EdDSA", typ: DPOP_JWT_TYP, jwk: publicJwk })
      .setIssuedAt(now)
      .setJti(randomUUID())
      .sign(device.privateKey);
  return { deviceJkt, credential, dpop };
}

async function mintFixture(
  identity: HostIdentity,
  environmentId: string,
  userId: string,
  authorizeDevice: () => Promise<number> = async () => 1,
) {
  const api = await generateKeyPair("EdDSA", { extractable: true });
  const apiJwk = await exportJWK(api.publicKey);
  const device = await generateKeyPair("EdDSA", { extractable: true });
  const publicKeyJwk = await exportJWK(device.publicKey);
  const deviceJkt = await calculateJwkThumbprint(publicKeyJwk, "sha256");
  const jwks: ApiJwks = {
    keys: [
      { kty: "OKP", crv: "Ed25519", x: apiJwk.x as string, kid: "api-1", alg: "EdDSA", use: "sig" },
    ],
  };
  const mintService = new HostMintService({
    authorizeDevice,
    identity,
    apiIssuer: API_ISSUER,
    environmentId,
    hostId: HOST_ID,
    keyGeneration: 1,
    ownerUserId: userId,
    getApiJwks: async () => jwks,
  });
  const mintRequest = async (): Promise<string> => {
    const now = Math.floor(Date.now() / 1_000);
    const grant = await new SignJWT({
      hostId: HOST_ID,
      environmentId,
      cnf: { jkt: deviceJkt },
      scope: [HOST_CONNECT_SCOPE],
    })
      .setProtectedHeader({ alg: "EdDSA", typ: GRANT_JWT_TYP, kid: "api-1" })
      .setIssuer(API_ISSUER)
      .setSubject(userId)
      .setAudience(SYNARA_RELAY_AUDIENCE)
      .setIssuedAt(now)
      .setExpirationTime(now + 60)
      .setJti(randomUUID())
      .sign(api.privateKey);
    return new SignJWT({ publicKeyJwk: publicKeyJwk as JWK, grant })
      .setProtectedHeader({ alg: "EdDSA", typ: MINT_REQUEST_JWT_TYP })
      .setIssuer(SYNARA_DEVICE_ISSUER)
      .setSubject(userId)
      .setAudience(`synara-host:${environmentId}`)
      .setIssuedAt(now)
      .setExpirationTime(now + 120)
      .setJti(randomUUID())
      .sign(device.privateKey);
  };
  return { mintService, deviceJkt, mintRequest };
}

describe("RemoteConnectionGateway", () => {
  it.each([
    "mint",
    "first-trust-read",
    "confirm-trust-read",
    "invalid-proof",
    "unapproved",
    "revoked-confirm",
  ] as const)(
    "distinguishes temporary %s unavailability from invalid device credentials on the wire",
    async (boundary) => {
      const identity = await hostIdentity("unavailable");
      const environmentId = "gateway-unavailable-environment";
      const peer = await devicePeer(identity, environmentId, "owner");
      const unavailable = new HostAuthorizationUnavailableError();
      const mint = await mintFixture(identity, environmentId, "owner", async () => {
        throw unavailable;
      });
      let authorizationReads = 0;
      const sessions = new RemoteSessionRegistry();
      const bridgeToLocal = vi.fn(async () => {});
      const gateway = new RemoteConnectionGateway({
        mintService: mint.mintService,
        identity,
        environmentId,
        keyGeneration: 1,
        sessions,
        authorizeDevice: async () => {
          authorizationReads++;
          if (
            boundary === "unapproved" ||
            (boundary === "revoked-confirm" && authorizationReads === 2)
          )
            throw new Error("Device approval is missing or revoked on this host");
          if (
            (boundary !== "confirm-trust-read" && boundary !== "revoked-confirm") ||
            authorizationReads === 2
          )
            throw unavailable;
        },
        bridgeToLocal,
      });
      const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
      await once(server, "listening");
      server.on("connection", (socket) => void gateway.accept(socket));
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("No socket address");
      const socket = new WebSocket(`ws://127.0.0.1:${address.port}`);
      try {
        await once(socket, "open");
        const closed = once(socket, "close");
        if (boundary === "mint") {
          socket.send(
            JSON.stringify({ v: 1, type: "mint_request", request: await mint.mintRequest() }),
          );
        } else {
          socket.send(
            JSON.stringify({
              v: 1,
              type: "session_authorize",
              client: controllerProtocol,
              credential:
                boundary === "invalid-proof" ? "invalid.signature.bytes" : peer.credential,
              dpop: await peer.dpop(),
            }),
          );
        }
        const [code] = (await closed) as [number];
        expect(code).toBe(
          ["invalid-proof", "unapproved", "revoked-confirm"].includes(boundary) ? 4501 : 1012,
        );
        expect(sessions.size).toBe(0);
        expect(bridgeToLocal).not.toHaveBeenCalled();
        if (boundary === "invalid-proof") expect(authorizationReads).toBe(0);
        if (boundary === "confirm-trust-read") expect(authorizationReads).toBe(2);
      } finally {
        socket.terminate();
        for (const client of server.clients) client.terminate();
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    },
  );

  it("bounds a non-ASCII mint error reason without changing its status or prefix", async () => {
    const message =
      "Sign-in failed: 身份验证服务暂时不可用，请稍后重试。如果问题仍然存在，请重新登录账户并联系管理员。";
    const socket = new TestSocket();
    const gateway = new RemoteConnectionGateway({
      mintService: {
        mint: async () => {
          throw new Error(message);
        },
      } as unknown as HostMintService,
      identity: {} as HostIdentity,
      environmentId: "mint-error-reason",
      keyGeneration: 1,
      authorizeDevice: async () => {},
      sessions: new RemoteSessionRegistry(),
      bridgeToLocal: vi.fn(async () => {}),
    });
    await gateway.accept(socket);

    socket.receive({ v: 1, type: "mint_request", request: "fixture-request" });
    await vi.waitFor(() => expect(socket.closes).toHaveLength(1));

    const close = socket.closes[0]!;
    expect(close.code).toBe(4501);
    expect(close.reason.startsWith("Sign-in failed: 身份验证")).toBe(true);
    expect(message.startsWith(close.reason)).toBe(true);
    expect(Buffer.byteLength(close.reason, "utf8")).toBeLessThanOrEqual(123);
  });

  it("keeps a stalled authorization retryable without extending its handshake budget", async () => {
    vi.useFakeTimers();
    try {
      const socket = new TestSocket();
      const sessions = new RemoteSessionRegistry();
      const bridgeToLocal = vi.fn(async () => {});
      const gateway = new RemoteConnectionGateway({
        mintService: {} as HostMintService,
        identity: {} as HostIdentity,
        environmentId: "stalled-authorization",
        keyGeneration: 1,
        authorizeDevice: async () => {},
        sessions,
        bridgeToLocal,
      });
      await gateway.accept(socket);
      await vi.advanceTimersByTimeAsync(14_999);
      expect(socket.closes).toEqual([]);
      await vi.advanceTimersByTimeAsync(1);
      expect(socket.closes).toEqual([{ code: 1012, reason: "Remote authorization timed out" }]);
      expect(sessions.size).toBe(0);
      expect(bridgeToLocal).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not register a peer that closes at the final authorization boundary", async () => {
    const identity = await hostIdentity("race");
    const environmentId = "gateway-race-environment";
    const peer = await devicePeer(identity, environmentId, "user-1");
    const socket = new TestSocket();
    const sessions = new RemoteSessionRegistry();
    const bridgeToLocal = vi.fn(async () => {});
    const gateway = new RemoteConnectionGateway({
      authorizeDevice: async () => {
        socket.close(1000, "peer left");
      },
      mintService: {} as HostMintService,
      identity,
      environmentId,
      keyGeneration: 1,
      sessions,
      bridgeToLocal,
    });
    await gateway.accept(socket);

    socket.receive({
      v: 1,
      type: "session_authorize",
      client: controllerProtocol,
      credential: peer.credential,
      dpop: await peer.dpop(),
    });
    await vi.waitFor(() => expect(socket.closes).toHaveLength(1));

    expect(sessions.size).toBe(0);
    expect(bridgeToLocal).not.toHaveBeenCalled();
  });

  it("bridges only once when two authorize frames arrive in the same tick", async () => {
    const identity = await hostIdentity("serial");
    const environmentId = "gateway-serial-environment";
    const peer = await devicePeer(identity, environmentId, "user-1");
    const sessions = new RemoteSessionRegistry();
    const bridgeToLocal = vi.fn(async () => {});
    const gateway = new RemoteConnectionGateway({
      authorizeDevice: async () => {},
      mintService: {} as HostMintService,
      identity,
      environmentId,
      keyGeneration: 1,
      sessions,
      bridgeToLocal,
    });
    const socket = new TestSocket();
    await gateway.accept(socket);
    const first = await peer.dpop();
    const second = await peer.dpop();
    expect(first).not.toBe(second);

    socket.receive({
      v: 1,
      type: "session_authorize",
      client: controllerProtocol,
      credential: peer.credential,
      dpop: first,
    });
    socket.receive({
      v: 1,
      type: "session_authorize",
      client: controllerProtocol,
      credential: peer.credential,
      dpop: second,
    });
    await vi.waitFor(() => expect(socket.frames("session_ready").length).toBeGreaterThan(0));
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(bridgeToLocal).toHaveBeenCalledTimes(1);
    expect(sessions.size).toBe(1);
    expect(socket.frames("session_ready")).toHaveLength(1);
    expect(socket.closes).toEqual([]);
  });

  it("refuses a second mint request once the handshake has left the mint state", async () => {
    const identity = await hostIdentity("mint-once");
    const environmentId = "gateway-mint-once-environment";
    const fixture = await mintFixture(identity, environmentId, "minted-user");
    const sessions = new RemoteSessionRegistry();
    const gateway = new RemoteConnectionGateway({
      authorizeDevice: async () => {},
      mintService: fixture.mintService,
      identity,
      environmentId,
      keyGeneration: 1,
      sessions,
      bridgeToLocal: vi.fn(async () => {}),
    });
    const socket = new TestSocket();
    await gateway.accept(socket);

    socket.receive({ v: 1, type: "mint_request", request: await fixture.mintRequest() });
    await vi.waitFor(() => expect(socket.frames("session_credential")).toHaveLength(1));
    socket.receive({ v: 1, type: "mint_request", request: await fixture.mintRequest() });
    await vi.waitFor(() => expect(socket.closes).toHaveLength(1));

    expect(socket.frames("session_credential")).toHaveLength(1);
    expect(socket.closes[0]?.code).toBe(4501);
  });

  it("completes mint_and_authorize in a single round trip and returns the minted credential", async () => {
    const identity = await hostIdentity("single-rtt");
    const environmentId = "gateway-single-rtt-environment";
    const fixture = await mintFixture(identity, environmentId, "single-rtt-user");
    const sessions = new RemoteSessionRegistry();
    const bridgeToLocal = vi.fn(async () => {});
    const authorizeDevice = vi.fn(async () => {});
    const gateway = new RemoteConnectionGateway({
      authorizeDevice,
      mintService: fixture.mintService,
      identity,
      environmentId,
      keyGeneration: 1,
      sessions,
      bridgeToLocal,
    });
    const socket = new TestSocket();
    await gateway.accept(socket);

    socket.receive({
      v: 2,
      type: "mint_and_authorize",
      request: await fixture.mintRequest(),
      client: controllerProtocol,
    });
    await vi.waitFor(() => expect(socket.frames("session_ready")).toHaveLength(1));

    const ready = socket.frames("session_ready")[0];
    expect(ready?.environmentId).toBe(environmentId);
    expect(typeof ready?.credential).toBe("string");
    expect(typeof ready?.expiresAtSeconds).toBe("number");
    expect(socket.frames("session_credential")).toHaveLength(0);
    expect(authorizeDevice).toHaveBeenCalledTimes(1);
    expect(bridgeToLocal).toHaveBeenCalledTimes(1);
    expect(sessions.size).toBe(1);
    expect(socket.closes).toEqual([]);
  });

  it("leaves out the compatibility answer only for a phone that got it from this process", async () => {
    const identity = await hostIdentity("known-instance");
    const environmentId = "gateway-known-instance-environment";
    const peer = await devicePeer(identity, environmentId, "user-1");
    const gateway = new RemoteConnectionGateway({
      authorizeDevice: async () => {},
      mintService: {} as HostMintService,
      identity,
      environmentId,
      keyGeneration: 1,
      sessions: new RemoteSessionRegistry(),
      bridgeToLocal: async () => {},
    });
    const authorize = async (knownServerInstanceId?: string) => {
      const socket = new TestSocket();
      await gateway.accept(socket);
      socket.receive({
        v: 1,
        type: "session_authorize",
        client: controllerProtocol,
        credential: peer.credential,
        dpop: await peer.dpop(),
        ...(knownServerInstanceId ? { knownServerInstanceId } : {}),
      });
      await vi.waitFor(() => expect(socket.frames("session_ready")).toHaveLength(1));
      return socket.frames("session_ready")[0]!;
    };
    const first = await authorize();
    const { serverInstanceId } = first.compatibility as WsBootstrapNegotiateResult;

    expect(await authorize("another-process")).toEqual(first);
    expect(await authorize(serverInstanceId)).toEqual({
      v: 2,
      type: "session_ready",
      environmentId,
    });
  });

  it.each([
    ["while it verifies the device", true],
    ["only if the phone asked for it", false],
  ])("holds RPC frames sent behind session_authorize %s", async (_name, earlyRpc) => {
    const identity = await hostIdentity("early-rpc");
    const environmentId = "gateway-early-rpc-environment";
    const peer = await devicePeer(identity, environmentId, "user-1");
    const sessions = new RemoteSessionRegistry();
    const forwarded: string[] = [];
    let trustReads = 0;
    const gateway = new RemoteConnectionGateway({
      authorizeDevice: async () => {
        expect(forwarded).toEqual([]);
        trustReads += 1;
        if (trustReads === 2) queueMicrotask(() => socket.receive({ id: "1" }));
      },
      mintService: {} as HostMintService,
      identity,
      environmentId,
      keyGeneration: 1,
      sessions,
      bridgeToLocal: async (relay, _peer, early) => {
        expect(trustReads).toBe(2);
        for (const raw of early) forwarded.push(raw.toString());
        relay.on("message", (raw) => forwarded.push(raw.toString()));
      },
    });
    const socket = new TestSocket();
    await gateway.accept(socket);

    socket.receive({
      v: 1,
      type: "session_authorize",
      client: controllerProtocol,
      credential: peer.credential,
      dpop: await peer.dpop(),
      ...(earlyRpc ? { earlyRpc } : {}),
    });
    socket.receive({ id: "0" });
    await vi.waitFor(() => expect(socket.frames("session_ready")).toHaveLength(1));
    socket.receive({ id: "2" });

    const live = ['{"id":"2"}'];
    expect(forwarded).toEqual(earlyRpc ? ['{"id":"0"}', '{"id":"1"}', ...live] : live);
  });

  it("never forwards early RPC frames when authorization fails or the queue overflows", async () => {
    const identity = await hostIdentity("early-rpc-refused");
    const environmentId = "gateway-early-rpc-refused-environment";
    const peer = await devicePeer(identity, environmentId, "user-1");
    const attempt = async (frames: number, authorizeDevice: () => Promise<void>) => {
      const bridgeToLocal = vi.fn(async () => {});
      const gateway = new RemoteConnectionGateway({
        authorizeDevice,
        mintService: {} as HostMintService,
        identity,
        environmentId,
        keyGeneration: 1,
        sessions: new RemoteSessionRegistry(),
        bridgeToLocal,
      });
      const socket = new TestSocket();
      await gateway.accept(socket);
      socket.receive({
        v: 1,
        type: "session_authorize",
        client: controllerProtocol,
        credential: peer.credential,
        dpop: await peer.dpop(),
        earlyRpc: true,
      });
      for (let id = 0; id < frames; id += 1) socket.receive({ id });
      await vi.waitFor(() => expect(socket.closes).toHaveLength(1));
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(bridgeToLocal).not.toHaveBeenCalled();
      expect(socket.sent).toEqual([]);
      return socket.closes[0]!.code;
    };

    expect(
      await attempt(1, async () => {
        throw new Error("Device approval is missing or revoked on this host");
      }),
    ).toBe(4501);
    expect(await attempt(8, async () => {})).toBe(1009);
  });
});
