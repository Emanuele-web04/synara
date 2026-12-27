import { WS_STREAM_WINDOW_HEADER } from "@synara/contracts";
import { Effect, Exit, Queue, Schema, Scope, Stream } from "effect";
import { Rpc, RpcGroup, RpcServer } from "effect/unstable/rpc";
import { afterEach, describe, expect, it } from "vitest";

import { MAX_STREAM_WINDOW, withStreamWindow } from "./wsStreamWindow";

type RpcProtocol = RpcServer.Protocol["Service"];
type ClientMessage = Parameters<Parameters<RpcProtocol["run"]>[0]>[1];

const CountRpc = Rpc.make("count", { success: Schema.Number, stream: true });
const CountGroup = RpcGroup.make(CountRpc);
const CLIENT = 0;
const scopes: Scope.Closeable[] = [];

afterEach(async () => {
  for (const scope of scopes.splice(0)) await Effect.runPromise(Scope.close(scope, Exit.void));
});

const settle = () => new Promise((resolve) => setTimeout(resolve, 10));

async function startServer(sizeOf: (value: number) => number = () => 1) {
  const scope = await Effect.runPromise(Scope.make());
  scopes.push(scope);
  const received = new Map<string, number[]>();
  const exited: string[] = [];
  let handle: Parameters<RpcProtocol["run"]>[0] | undefined;
  const protocol = withStreamWindow(
    {
      run: (next) => {
        handle = next;
        return Effect.never;
      },
      disconnects: await Effect.runPromise(Queue.make<number>()),
      send: (_clientId, response) =>
        Effect.sync(() => {
          if (response._tag === "Exit") exited.push(response.requestId);
          if (response._tag !== "Chunk") return;
          const values = received.get(response.requestId) ?? [];
          received.set(response.requestId, [...values, ...(response.values as readonly number[])]);
        }),
      end: () => Effect.void,
      clientIds: Effect.succeed(new Set([CLIENT])),
      initialMessage: Effect.succeedNone,
      supportsAck: true,
      supportsTransferables: false,
      supportsSpanPropagation: true,
    },
    (response) => sizeOf((response as { values: number[] }).values[0]!),
  );
  await Effect.runPromise(
    RpcServer.make(CountGroup).pipe(
      Effect.provideService(RpcServer.Protocol, protocol),
      // One value per chunk.
      Effect.provide(
        CountGroup.toLayer({ count: () => Stream.range(0, 99).pipe(Stream.rechunk(1)) }),
      ),
      Effect.forkIn(scope),
      Scope.provide(scope),
    ),
  );
  await settle();
  const deliver = async (message: ClientMessage) => {
    await Effect.runPromise(handle!(CLIENT, message));
    await settle();
  };
  return {
    exited,
    received: (id: string) => received.get(id) ?? [],
    open: (id: string, window?: string) =>
      deliver({
        _tag: "Request",
        id,
        tag: "count",
        payload: null,
        headers: window === undefined ? [] : [[WS_STREAM_WINDOW_HEADER, window]],
      }),
    ack: (requestId: string) => deliver({ _tag: "Ack", requestId }),
    interrupt: (requestId: string) => deliver({ _tag: "Interrupt", requestId }),
  };
}

describe("withStreamWindow", () => {
  it.each([undefined, "1", "0", "-4", "lots"])(
    "keeps one unacknowledged chunk for window %s",
    async (window) => {
      const server = await startServer();
      await server.open("1", window);
      expect(server.received("1")).toEqual([0]);
      await server.ack("1");
      expect(server.received("1")).toEqual([0, 1]);
    },
  );

  it.each([
    ["3", 3],
    ["500", MAX_STREAM_WINDOW],
  ])("sends window %s in order, then one chunk per Ack", async (window, limit) => {
    const server = await startServer();
    await server.open("1", window);
    expect(server.received("1")).toEqual(Array.from({ length: limit }, (_, index) => index));
    await server.ack("1");
    await server.ack("1");
    expect(server.received("1")).toEqual(Array.from({ length: limit + 2 }, (_, index) => index));
  });

  it("stops ahead of the window once the socket holds too many bytes", async () => {
    const server = await startServer((value) => (value === 1 ? 2 * 1024 * 1024 : 1));
    await server.open("1", "8");
    expect(server.received("1")).toEqual([0, 1]);
    // The large chunk is still unacknowledged after the first Ack.
    await server.ack("1");
    expect(server.received("1")).toEqual([0, 1]);
    await server.ack("1");
    expect(server.received("1")).toHaveLength(2 + MAX_STREAM_WINDOW);
  });

  it("shares a bounded window between streams and returns it when one ends", async () => {
    const server = await startServer();
    const ids = Array.from({ length: 6 }, (_, index) => String(index + 1));
    for (const id of ids) await server.open(id, "8");
    expect(ids.map((id) => server.received(id).length)).toEqual([8, 8, 8, 8, 1, 1]);
    await server.interrupt("1");
    expect(server.exited).toEqual(["1"]);
    await server.ack("5");
    expect(server.received("5")).toHaveLength(8);
  });

  it("delivers a finite stream completely and ends it", async () => {
    const server = await startServer();
    await server.open("1", "8");
    for (let index = 0; index < 100; index += 1) await server.ack("1");
    expect(server.received("1")).toEqual(Array.from({ length: 100 }, (_, index) => index));
    expect(server.exited).toEqual(["1"]);
  });
});
