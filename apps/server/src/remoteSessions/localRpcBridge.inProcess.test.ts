import { EventEmitter } from "node:events";
import http from "node:http";
import type { AddressInfo } from "node:net";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { Effect, Exit, Scope } from "effect";
import { HttpServerRequest, HttpServerResponse } from "effect/unstable/http";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { SessionCredentialServiceShape } from "../auth/Services/SessionCredentialService";
import { makeBoundedNodeHttpServer, upgradeNativeWebSocket } from "../nodeHttpServer";
import type { RelaySocket } from "../relaySocket";
import { bridgeRemoteSocketToLocalRpc } from "./localRpcBridge";

class Phone extends EventEmitter {
  readyState = 1;
  readonly received: string[] = [];
  readonly closes: number[] = [];

  send(data: string | Uint8Array): void {
    this.received.push(String(data));
  }

  close(code = 1000): void {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.closes.push(code);
    this.emit("close", code, Buffer.from(""));
  }
}

const sessions = {
  issue: () => Effect.succeed({ sessionId: "session", token: "token" }),
  issueWebSocketToken: () => Effect.succeed({ token: "ws-token" }),
  revoke: () => Effect.succeed(true),
} as unknown as SessionCredentialServiceShape;

const scopes: Scope.Closeable[] = [];

afterEach(async () => {
  for (const scope of scopes.splice(0)) await Effect.runPromise(Scope.close(scope, Exit.void));
});

async function serve(
  route: Effect.Effect<
    HttpServerResponse.HttpServerResponse,
    never,
    HttpServerRequest.HttpServerRequest | Scope.Scope
  >,
): Promise<number> {
  const scope = await Effect.runPromise(Scope.make("sequential"));
  scopes.push(scope);
  return Effect.runPromise(
    Scope.provide(
      Effect.gen(function* () {
        let nodeServer!: http.Server;
        const server = yield* makeBoundedNodeHttpServer(() => (nodeServer = http.createServer()), {
          host: "127.0.0.1",
          port: 0,
        });
        yield* server.serve(Effect.scoped(route));
        return (nodeServer.address() as AddressInfo).port;
      }).pipe(Effect.provide(NodeServices.layer)),
      scope,
    ),
  );
}

const connect = (phone: Phone, listeningPort: number, early: Buffer[] = []) =>
  bridgeRemoteSocketToLocalRpc(
    phone as unknown as RelaySocket,
    { userId: "user", expiresAtSeconds: Math.floor(Date.now() / 1_000) + 60 },
    { listeningPort, sessions },
    early,
  );

describe("bridgeRemoteSocketToLocalRpc over the in-process link", () => {
  it("relays answers the route gives in the same turn, after the session is ready", async () => {
    const port = await serve(
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        const socket = yield* Effect.orDie(upgradeNativeWebSocket(request.source));
        socket.on("message", (data, binary) => socket.send(data, { binary }));
        yield* Effect.promise(
          () => new Promise<void>((resolve) => socket.once("close", () => resolve())),
        );
        return HttpServerResponse.empty();
      }),
    );

    for (let connection = 0; connection < 5; connection += 1) {
      const phone = new Phone();
      await connect(phone, port, [Buffer.from("first"), Buffer.from("second")]);
      phone.send("ready");
      await vi.waitFor(() => expect(phone.received).toEqual(["ready", "first", "second"]));
      phone.close();
    }
  });

  it.each([401, 503])("survives a route that refuses the upgrade with %i", async (status) => {
    const port = await serve(Effect.succeed(HttpServerResponse.text("refused", { status })));
    const phone = new Phone();

    await expect(connect(phone, port)).rejects.toThrow(`Unexpected server response: ${status}`);
    // Node reuses or drops the refused connection in later turns, outside the bridge's promise.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(phone.readyState).toBe(3);
  });
});
