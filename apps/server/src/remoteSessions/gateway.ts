import { WsBootstrapNegotiateInput, type WsBootstrapNegotiateResult } from "@synara/contracts";
import { Effect, Schema } from "effect";
import { negotiateWsCompatibility } from "../wsCompatibility";
import { randomUUID } from "node:crypto";

import {
  HOST_SESSION_CLOSE_AUTH_FAILED,
  HOST_SESSION_CLOSE_PROTOCOL_ERROR,
} from "@synara/contracts";
import WebSocket, { type RawData } from "ws";

import type { HostMintService } from "../hostAuth";
import {
  HostAuthorizationUnavailableError,
  JwtReplayCache,
  verifySessionCredential,
} from "../hostAuth";
import type { HostIdentity } from "../hostIdentity";
import type { RelaySocket } from "../relaySocket";
import { RemoteSessionRegistry } from "./sessionRegistry";

const REMOTE_PROTOCOL_ERROR = HOST_SESSION_CLOSE_PROTOCOL_ERROR;
const REMOTE_AUTH_ERROR = HOST_SESSION_CLOSE_AUTH_FAILED;

export interface RemoteConnectionGatewayOptions {
  readonly mintService: HostMintService;
  readonly identity: HostIdentity;
  readonly environmentId: string;
  readonly keyGeneration: number;
  readonly authorizeDevice: (
    userId: string,
    deviceJkt: string,
    generation: number,
  ) => Promise<void>;
  readonly sessions: RemoteSessionRegistry;
  readonly bridgeToLocal: (
    socket: RelaySocket,
    peer: {
      readonly userId: string;
      readonly deviceJkt: string;
      readonly trustGeneration: number;
      readonly expiresAtSeconds: number;
      readonly client: WsBootstrapNegotiateInput;
      readonly compatibility: WsBootstrapNegotiateResult;
    },
    /** Must be forwarded before anything the socket delivers after this call. */
    earlyRpc: ReadonlyArray<RawData>,
  ) => Promise<void>;
  readonly presentationHtu?: string;
}

function parseFrame(raw: RawData): Record<string, unknown> {
  const value: unknown = JSON.parse(raw.toString());
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("remote handshake frame must be an object");
  }
  return value as Record<string, unknown>;
}

// Keep the existing ASCII limit below the 123-byte wire maximum without splitting Unicode.
function boundedCloseReason(message: string): string {
  let reason = "";
  for (const character of message) {
    if (Buffer.byteLength(reason + character, "utf8") > 120) break;
    reason += character;
  }
  return reason;
}

export class RemoteConnectionGateway {
  readonly #dpopReplays = new JwtReplayCache();

  constructor(readonly options: RemoteConnectionGatewayOptions) {}

  async accept(
    socket: RelaySocket,
    via: "direct" | "relay" | "cloudflare" | "ssh-forward" = "direct",
  ): Promise<void> {
    let state: "mint" | "authorize" | "bridged" = "mint";
    let removeSession: (() => void) | undefined;
    let socketClosed = socket.readyState !== WebSocket.OPEN;
    let queuedBytes = 0;
    let queuedFrames = 0;
    const waiting: RawData[] = [];
    let holdsEarlyRpc = false;
    let handedOver = false;
    const handshakeTimer = setTimeout(
      () => socket.close(1012, "Remote authorization timed out"),
      15_000,
    );
    handshakeTimer.unref();
    // A terminal close is not replayed to later listeners; observe it before the first handshake await.
    socket.on("close", () => {
      socketClosed = true;
      clearTimeout(handshakeTimer);
      removeSession?.();
      removeSession = undefined;
    });
    // ws delivers frames synchronously, so handle handshake frames serially or two authorize frames both bridge the socket.
    let handshake: Promise<void> = Promise.resolve();
    socket.on("message", (raw, binary) => {
      if (handedOver || socketClosed || (state === "bridged" && !holdsEarlyRpc)) return;
      const bytes = Array.isArray(raw)
        ? raw.reduce((size, chunk) => size + chunk.length, 0)
        : raw.byteLength;
      queuedBytes += bytes;
      queuedFrames += 1;
      if (binary || queuedBytes > 64 * 1024 || queuedFrames > 8) {
        socket.close(1009, "Remote authorization frame limit exceeded");
        return;
      }
      waiting.push(raw);
      handshake = handshake.then(async () => {
        if (state === "bridged" || socketClosed) return;
        waiting.shift();
        queuedBytes -= bytes;
        queuedFrames -= 1;
        try {
          const frame = parseFrame(raw);
          let peer: {
            readonly userId: string;
            readonly deviceJkt: string;
            readonly trustGeneration: number;
            readonly expiresAtSeconds: number;
          };
          let issuedCredential:
            | { readonly credential: string; readonly expiresAtSeconds: number }
            | undefined;
          if (
            state === "mint" &&
            frame.v === 1 &&
            frame.type === "mint_request" &&
            typeof frame.request === "string"
          ) {
            const minted = await this.options.mintService.mint(frame.request);
            socket.send(
              JSON.stringify({
                v: 1,
                type: "session_credential",
                credential: minted.credential,
                expiresAtSeconds: minted.expiresAtSeconds,
              }),
            );
            state = "authorize";
            return;
          }
          if (
            state === "mint" &&
            frame.v === 2 &&
            frame.type === "mint_and_authorize" &&
            typeof frame.request === "string"
          ) {
            const minted = await this.options.mintService.mint(frame.request);
            peer = {
              userId: minted.userId,
              deviceJkt: minted.deviceJkt,
              trustGeneration: minted.trustGeneration,
              expiresAtSeconds: minted.expiresAtSeconds,
            };
            issuedCredential = {
              credential: minted.credential,
              expiresAtSeconds: minted.expiresAtSeconds,
            };
          } else {
            if (
              frame.v !== 1 ||
              frame.type !== "session_authorize" ||
              typeof frame.credential !== "string" ||
              typeof frame.dpop !== "string"
            ) {
              throw new Error(
                state === "mint"
                  ? "expected mint_request or session_authorize frame"
                  : "expected session_authorize frame",
              );
            }
            peer = await verifySessionCredential({
              credential: frame.credential,
              dpop: frame.dpop,
              identity: this.options.identity,
              environmentId: this.options.environmentId,
              keyGeneration: this.options.keyGeneration,
              expectedHtu: this.options.presentationHtu ?? "synara://remote/session",
              expectedHtm: "CONNECT",
              replayCache: this.#dpopReplays,
            });
            await this.options.authorizeDevice(peer.userId, peer.deviceJkt, peer.trustGeneration);
          }
          if (socketClosed || socket.readyState !== WebSocket.OPEN) return;
          const id = randomUUID();
          removeSession = this.options.sessions.add({
            id,
            ...peer,
            startedAt: new Date().toISOString(),
            via,
            close: (code, reason) => socket.close(code, reason),
          });
          // Registration precedes the second trust read, so a revoke racing the first read closes this entry or is seen before bridging.
          await this.options.authorizeDevice(peer.userId, peer.deviceJkt, peer.trustGeneration);
          if (socketClosed || socket.readyState !== WebSocket.OPEN) return;
          holdsEarlyRpc = frame.earlyRpc === true;
          state = "bridged";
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
            socket.close(1008, "Incompatible renderer protocol");
            return;
          }
          handedOver = true;
          await this.options.bridgeToLocal(
            socket,
            { ...peer, client, compatibility: negotiated.compatibility },
            holdsEarlyRpc ? waiting.splice(0) : [],
          );
          if (socketClosed || socket.readyState !== WebSocket.OPEN) {
            removeSession?.();
            removeSession = undefined;
            return;
          }
          // Do not invite traffic until the local WS path is ready, or a fast peer can lose its first RPC frame during async setup.
          clearTimeout(handshakeTimer);
          socket.send(
            JSON.stringify({
              v: 2,
              type: "session_ready",
              // The phone still holds the answer this process gave it before.
              ...(frame.knownServerInstanceId === negotiated.compatibility.serverInstanceId
                ? {}
                : { compatibility: negotiated.compatibility }),
              environmentId: this.options.environmentId,
              ...(issuedCredential
                ? {
                    credential: issuedCredential.credential,
                    expiresAtSeconds: issuedCredential.expiresAtSeconds,
                  }
                : {}),
            }),
          );
        } catch (error) {
          removeSession?.();
          removeSession = undefined;
          socket.close(
            error instanceof HostAuthorizationUnavailableError
              ? 1012
              : state === "mint" || state === "authorize"
                ? REMOTE_AUTH_ERROR
                : REMOTE_PROTOCOL_ERROR,
            boundedCloseReason(
              error instanceof Error ? error.message : "remote authentication failed",
            ),
          );
        }
      });
    });
  }
}
