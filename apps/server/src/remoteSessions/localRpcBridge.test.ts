import { EventEmitter } from "node:events";

import { Effect } from "effect";
import WebSocket from "ws";
import { describe, expect, it, vi } from "vitest";

import { WS_FEATURE_PATH, WS_FEATURE_UNCOMPRESSED_QUERY } from "@synara/contracts";

import type { SessionCredentialServiceShape } from "../auth/Services/SessionCredentialService";
import { upgradeOptsOutOfCompression, upgradePathAllowsCompression } from "../nodeHttpServer";
import type { RelaySocket } from "../relaySocket";
import { bridgeRemoteSocketToLocalRpc, normalizeRelayFrame } from "./localRpcBridge";

interface FakeInternalSocket extends EventEmitter {
  readyState: number;
  accept(): void;
  reportClose(code: number, reason?: string): void;
}

const internalSockets = vi.hoisted(() => ({ created: [] as FakeInternalSocket[] }));

vi.mock("ws", async () => {
  const { EventEmitter: Emitter } = await import("node:events");
  class FakeWebSocket extends Emitter {
    static readonly CONNECTING = 0;
    static readonly OPEN = 1;
    static readonly CLOSING = 2;
    static readonly CLOSED = 3;
    readyState = 0;
    constructor(readonly url: string) {
      super();
      internalSockets.created.push(this as unknown as FakeInternalSocket);
    }
    send(): void {}
    close(code = 1000, reason = ""): void {
      this.readyState = 3;
      this.emit("close", code, Buffer.from(reason));
    }
    terminate(): void {
      this.readyState = 3;
    }
    accept(): void {
      this.readyState = 1;
      this.emit("open");
    }
    reportClose(code: number, reason = ""): void {
      this.readyState = 3;
      this.emit("close", code, Buffer.from(reason));
    }
  }
  return { default: FakeWebSocket, WebSocket: FakeWebSocket };
});

class TestRelaySocket extends EventEmitter {
  readyState: number = WebSocket.OPEN;
  readonly closes: Array<{ code: number; reason: string }> = [];

  send(): void {}

  close(code = 1000, reason = ""): void {
    if (this.readyState === WebSocket.CLOSED) return;
    this.readyState = WebSocket.CLOSED;
    this.closes.push({ code, reason });
    this.emit("close", code, Buffer.from(reason));
  }

  override removeAllListeners(event?: "open" | "message" | "close" | "error"): this {
    return super.removeAllListeners(event);
  }
}

function stubSessions(revoked: string[] = []): SessionCredentialServiceShape {
  return {
    cookieName: "synara-test",
    issue: () =>
      Effect.succeed({
        sessionId: "session-1",
        token: "session-token",
        method: "bearer-session-token",
        client: { label: "remote", deviceType: "unknown" },
        expiresAt: {} as never,
        role: "client" as const,
      }),
    issueWebSocketToken: () => Effect.succeed({ token: "ws-token", expiresAt: {} as never }),
    revoke: (sessionId: string) =>
      Effect.sync(() => {
        revoked.push(sessionId);
        return true;
      }),
  } as unknown as SessionCredentialServiceShape;
}

async function establishedBridge(): Promise<{
  external: TestRelaySocket;
  internal: FakeInternalSocket;
}> {
  internalSockets.created.length = 0;
  const external = new TestRelaySocket();
  const bridge = bridgeRemoteSocketToLocalRpc(
    external as unknown as RelaySocket,
    { userId: "user-1", expiresAtSeconds: Math.floor(Date.now() / 1_000) + 60 },
    { listeningPort: 1, sessions: stubSessions() },
  );
  const internal = await vi.waitFor(() => {
    const socket = internalSockets.created[0];
    if (!socket) throw new Error("internal socket was not created");
    return socket;
  });
  internal.accept();
  await bridge;
  return { external, internal };
}

describe("normalizeRelayFrame", () => {
  it("preserves text and binary frame kinds and bytes", () => {
    expect(normalizeRelayFrame(Buffer.from("text-frame"), false)).toBe("text-frame");
    const binary = Buffer.from([0, 255, 1, 127]);
    expect(normalizeRelayFrame(binary, true)).toEqual(binary);
  });
});

describe("bridgeRemoteSocketToLocalRpc", () => {
  it("dials the compressed feature route: a remote peer never opts its leg out", async () => {
    const { internal } = await establishedBridge();
    const target = new URL((internal as unknown as { url: string }).url);

    expect(target.pathname).toBe(WS_FEATURE_PATH);
    expect(target.searchParams.has(WS_FEATURE_UNCOMPRESSED_QUERY.name)).toBe(false);
    const requestTarget = `${target.pathname}${target.search}`;
    expect(upgradePathAllowsCompression(requestTarget)).toBe(true);
    expect(upgradeOptsOutOfCompression(requestTarget)).toBe(false);
  });

  it("preserves an oversized response refusal even when its local close reports 1006", async () => {
    const { external, internal } = await establishedBridge();
    internal.emit(
      "error",
      Object.assign(new Error("response too large"), { code: "WS_ERR_UNSUPPORTED_MESSAGE_LENGTH" }),
    );
    internal.reportClose(1006);
    expect(external.closes).toEqual([
      { code: 1009, reason: "Remote response exceeds the message limit" },
    ]);
  });

  it("forwards early frames before the ones that arrive while the local socket opens", async () => {
    internalSockets.created.length = 0;
    const external = new TestRelaySocket();
    const bridge = bridgeRemoteSocketToLocalRpc(
      external as unknown as RelaySocket,
      { userId: "user-1", expiresAtSeconds: Math.floor(Date.now() / 1_000) + 60 },
      { listeningPort: 1, sessions: stubSessions() },
      [Buffer.from("early")],
    );
    external.emit("message", Buffer.from("setup"), false);
    const internal = await vi.waitFor(() => {
      const socket = internalSockets.created[0];
      if (!socket) throw new Error("internal socket was not created");
      return socket;
    });
    const sent: string[] = [];
    Object.assign(internal, {
      extensions: "",
      bufferedAmount: 0,
      send: (data: string) => void sent.push(data),
    });
    internal.accept();
    await bridge;
    external.emit("message", Buffer.from("live"), false);

    expect(sent).toEqual(["early", "setup", "live"]);
  });

  it("revokes a session issued after the remote peer drops during setup", async () => {
    let finishTokenIssue: (() => void) | undefined;
    let tokenIssueStarted: (() => void) | undefined;
    const tokenStarted = new Promise<void>((resolve) => {
      tokenIssueStarted = resolve;
    });
    const tokenIssued = new Promise<void>((resolve) => {
      finishTokenIssue = resolve;
    });
    const revoked: string[] = [];
    const sessions = {
      ...stubSessions(revoked),
      issueWebSocketToken: () =>
        Effect.promise(async () => {
          tokenIssueStarted?.();
          await tokenIssued;
          return { token: "ws-token", expiresAt: {} as never };
        }),
    } as unknown as SessionCredentialServiceShape;
    const external = new TestRelaySocket();

    const bridge = bridgeRemoteSocketToLocalRpc(
      external as unknown as RelaySocket,
      { userId: "user-1", expiresAtSeconds: Math.floor(Date.now() / 1_000) + 60 },
      { listeningPort: 1, sessions },
    );
    await tokenStarted;
    external.close(1001, "peer left");
    finishTokenIssue?.();

    await expect(bridge).rejects.toThrow("remote peer closed during local RPC setup");
    expect(revoked).toEqual(["session-1"]);
  });

  it.each([
    ["1005 (no status received)", 1005],
    ["1006 (abnormal closure)", 1006],
    ["1015 (TLS handshake failure)", 1015],
  ])("substitutes 1001 for locally-reported %s", async (_label, reported) => {
    const { external, internal } = await establishedBridge();

    internal.reportClose(reported, "internal gone");

    expect(external.closes).toEqual([{ code: 1001, reason: "internal gone" }]);
  });

  it.each([
    ["0", 0],
    ["999", 999],
    ["5000", 5000],
  ])("substitutes 1001 for out-of-range close code %s", async (_label, reported) => {
    const { external, internal } = await establishedBridge();

    internal.reportClose(reported);

    expect(external.closes).toEqual([{ code: 1001, reason: "" }]);
  });

  it.each([
    ["1000 (normal closure)", 1000],
    ["4503 (host session revoked)", 4503],
  ])("forwards legal close code %s unchanged", async (_label, code) => {
    const { external, internal } = await establishedBridge();

    internal.reportClose(code, "bye");

    expect(external.closes).toEqual([{ code, reason: "bye" }]);
  });
});
