import { WS_STREAM_WINDOW_HEADER } from "@synara/contracts";
import { Effect } from "effect";
import { type Rpc, type RpcGroup, RpcSerialization, RpcServer } from "effect/unstable/rpc";

export const MAX_STREAM_WINDOW = 8;
// Beyond the one chunk every stream may always have in flight; the relay drops a peer that queues 128 frames or 8 MiB.
const MAX_SOCKET_UNACKED_CHUNKS = 32;
const MAX_SOCKET_UNACKED_SIZE = 1024 * 1024;

type RpcProtocol = RpcServer.Protocol["Service"];
type RequestMessage = Extract<
  Parameters<Parameters<RpcProtocol["run"]>[0]>[1],
  { readonly _tag: "Request" }
>;

interface StreamWindow {
  readonly limit: number;
  readonly unacked: number[];
  blocked: boolean;
}

interface SocketWindow {
  readonly streams: Map<string, StreamWindow>;
  chunks: number;
  size: number;
}

function requestedWindow(request: RequestMessage): number {
  const value = request.headers.findLast(
    ([name]) => name.toLowerCase() === WS_STREAM_WINDOW_HEADER,
  )?.[1];
  const requested = Number(value);
  return Number.isSafeInteger(requested) ? Math.min(MAX_STREAM_WINDOW, requested) : 1;
}

function release(socket: SocketWindow, stream: StreamWindow): boolean {
  const hasRoom =
    stream.unacked.length === 0 ||
    (stream.unacked.length < stream.limit &&
      socket.chunks < MAX_SOCKET_UNACKED_CHUNKS &&
      socket.size < MAX_SOCKET_UNACKED_SIZE);
  if (!stream.blocked || !hasRoom) return false;
  stream.blocked = false;
  return true;
}

function settleOldest(socket: SocketWindow, stream: StreamWindow): void {
  const size = stream.unacked.shift();
  if (size === undefined) return;
  socket.chunks -= 1;
  socket.size -= size;
}

/**
 * RpcServer waits for each stream chunk's Ack before sending the next, which costs a round trip per chunk.
 * For a stream that asks for a window, this answers that Ack itself while the window has room.
 */
export function withStreamWindow(
  protocol: RpcProtocol,
  encodedSize: (response: object) => number,
): RpcProtocol {
  const sockets = new Map<number, SocketWindow>();
  let acknowledge = (_clientId: number, _requestId: string): Effect.Effect<void> => Effect.void;

  const openStream = (clientId: number, requestId: string, limit: number) =>
    Effect.map(protocol.clientIds, (clientIds) => {
      let socket = sockets.get(clientId);
      if (!socket) {
        for (const id of sockets.keys()) if (!clientIds.has(id)) sockets.delete(id);
        socket = { streams: new Map(), chunks: 0, size: 0 };
        sockets.set(clientId, socket);
      }
      if (!socket.streams.has(requestId))
        socket.streams.set(requestId, { limit, unacked: [], blocked: false });
    });

  return {
    ...protocol,
    run: (handle) => {
      acknowledge = (clientId, requestId) => handle(clientId, { _tag: "Ack", requestId });
      return protocol.run((clientId, message) => {
        if (message._tag === "Request") {
          const limit = requestedWindow(message);
          return limit > 1
            ? Effect.andThen(
                openStream(clientId, String(message.id), limit),
                handle(clientId, message),
              )
            : handle(clientId, message);
        }
        const socket = message._tag === "Ack" ? sockets.get(clientId) : undefined;
        const stream =
          message._tag === "Ack" ? socket?.streams.get(String(message.requestId)) : undefined;
        if (!socket || !stream) return handle(clientId, message);
        settleOldest(socket, stream);
        return release(socket, stream) ? handle(clientId, message) : Effect.void;
      });
    },
    send: (clientId, response, transferables) => {
      const written = protocol.send(clientId, response, transferables);
      if (response._tag !== "Chunk" && response._tag !== "Exit") return written;
      const socket = sockets.get(clientId);
      const stream = socket?.streams.get(response.requestId);
      if (!socket || !stream) return written;
      if (response._tag === "Exit") {
        while (stream.unacked.length > 0) settleOldest(socket, stream);
        socket.streams.delete(response.requestId);
        return written;
      }
      const size = encodedSize(response);
      stream.unacked.push(size);
      stream.blocked = true;
      socket.chunks += 1;
      socket.size += size;
      return Effect.andThen(
        written,
        Effect.suspend(() =>
          release(socket, stream) ? acknowledge(clientId, response.requestId) : Effect.void,
        ),
      );
    },
  };
}

/** `RpcServer.toHttpEffectWebsocket` with {@link withStreamWindow}. */
export const toWindowedHttpEffectWebsocket = <Rpcs extends Rpc.Any>(
  group: RpcGroup.RpcGroup<Rpcs>,
  options?: Parameters<typeof RpcServer.toHttpEffectWebsocket>[1],
) =>
  Effect.gen(function* () {
    const serialization = yield* RpcSerialization.RpcSerialization;
    const encodedSizes = new WeakMap<object, number>();
    const { httpEffect, protocol } = yield* RpcServer.makeProtocolWithHttpEffectWebsocket.pipe(
      Effect.provideService(RpcSerialization.RpcSerialization, {
        ...serialization,
        makeUnsafe: () => {
          const parser = serialization.makeUnsafe();
          return {
            decode: parser.decode,
            encode: (response) => {
              const encoded = parser.encode(response);
              if (encoded !== undefined && typeof response === "object" && response !== null)
                encodedSizes.set(response, encoded.length);
              return encoded;
            },
          };
        },
      }),
    );
    yield* RpcServer.make(group, options).pipe(
      Effect.provideService(
        RpcServer.Protocol,
        withStreamWindow(protocol, (response) => encodedSizes.get(response) ?? 0),
      ),
      Effect.forkScoped,
    );
    return httpEffect;
  });
